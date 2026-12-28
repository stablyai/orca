import { useCallback, useEffect, useRef } from 'react'
import { requireGitOwnerTarget } from './worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { wslBranchCompareRefusals } from './wsl-status-refusals'
import { readSourceControlBranchCompare, type ReviewCompareBase } from './read-branch-compare'
import { useWslRefusalRecovery } from './use-refresh-on-host-contact'
import { useAppStore } from '@/store/index'
import { createLoadingBranchCompareSummary } from '@/store/slices/editor/git/branch-compare-state'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import { shouldClearBranchCompareForMissingBase } from '../../../../../../shared/source-control/decisions/source-control-base-ref-resolution'
import { slowTaskRequiredIdleMs } from '../../../../lib/source-control/refresh/coalesced-poll-runner'
import { useBranchCompareRefreshTriggers } from './use-branch-compare-refresh-triggers'
import { runWithFinally } from '@/lib/run-with-finally'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'

// Slow polls idle for their own duration; explicit mutation/base/manual refreshes remain immediate.
export const BRANCH_REFRESH_INTERVAL_MS = 30_000
const BRANCH_REFRESH_IDLE_MULTIPLIER = 1
const BRANCH_REFRESH_MAX_INTERVAL_MS = 5 * 60_000

type BranchCompareRefreshKind = 'immediate' | 'interval'
type BranchComparePacing = { lastRunEndedAt: number; lastRunDurationMs: number }

function branchCompareAllowedAt(pacing: BranchComparePacing | undefined): number {
  if (!pacing) {
    return -Infinity
  }
  return (
    pacing.lastRunEndedAt +
    slowTaskRequiredIdleMs(
      pacing.lastRunDurationMs,
      BRANCH_REFRESH_IDLE_MULTIPLIER,
      BRANCH_REFRESH_INTERVAL_MS,
      BRANCH_REFRESH_MAX_INTERVAL_MS
    )
  )
}

export function useSourceControlBranchCompare({
  activeRepoTarget,
  activeWorktreeId,
  worktreePath,
  compareBaseRef,
  defaultBaseRefPending,
  reviewCompareBase,
  isFolder,
  branchName,
  isBranchVisible,
  activeGitStatusHead,
  remoteStatus
}: {
  activeRepoTarget: RuntimeClientTarget | null
  activeWorktreeId: string | null
  worktreePath: string | null
  compareBaseRef: string | null
  defaultBaseRefPending: boolean
  reviewCompareBase: ReviewCompareBase | null
  isFolder: boolean
  branchName: string
  isBranchVisible: boolean
  activeGitStatusHead: string | null
  remoteStatus: GitUpstreamStatus | undefined
}) {
  const scope = useSourceControlScope()
  const branchCompareInFlightRef = useRef(false)
  const branchCompareRerunRef = useRef<BranchCompareRefreshKind | null>(null)
  const branchCompareRunPromiseRef = useRef<Promise<void> | null>(null)
  const branchCompareRecoveryPendingRef = useRef(false)
  const refreshBranchCompareRef = useRef<() => Promise<void>>(async () => {})
  const recoverBranchCompareRef = useRef<() => Promise<void>>(async () => {})
  const startBranchCompareRef = useRef<(kind: BranchCompareRefreshKind) => Promise<void>>(
    async () => {}
  )
  const branchComparePollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const branchComparePollEnabledRef = useRef(false)
  // The panel is not remounted per worktree, so each worktree keeps its own pacing.
  const branchComparePacingByWorktreeRef = useRef(new Map<string, BranchComparePacing>())
  const scheduleBranchComparePollRef = useRef<() => void>(() => {})

  const runBranchCompare = useCallback(
    async (kind: BranchCompareRefreshKind) => {
      if (!activeWorktreeId || !worktreePath || !compareBaseRef || isFolder) {
        return
      }
      const requestKey = `${activeWorktreeId}:${compareBaseRef}:${Date.now()}`
      const summary = useAppStore.getState().gitBranchCompareSummaryByWorktree[activeWorktreeId]
      useAppStore
        .getState()
        .beginGitBranchCompareRequest(activeWorktreeId, requestKey, compareBaseRef, {
          preserveExistingSummary: !!summary && summary.baseRef === compareBaseRef
        })
      try {
        const result = await readSourceControlBranchCompare(
          {
            // Compare on the repo owner, which may differ from the focused host.
            target: requireGitOwnerTarget(activeRepoTarget),
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId: sourceControlConnectionId(scope, activeWorktreeId)
          },
          compareBaseRef,
          reviewCompareBase,
          kind
        )
        useAppStore.getState().setGitBranchCompareResult(activeWorktreeId, requestKey, result)
      } catch (error) {
        useAppStore.getState().setGitBranchCompareResult(activeWorktreeId, requestKey, {
          summary: {
            ...createLoadingBranchCompareSummary(compareBaseRef),
            compareRef: branchName,
            status: 'error',
            // Without Electron's "Error invoking remote method …: SomeError:" wrapper.
            errorMessage:
              error instanceof Error
                ? (unwrapIpcErrorMessage(error.message) ?? error.message)
                : 'Branch compare failed'
          },
          entries: []
        })
      }
    },
    [
      scope,
      activeRepoTarget,
      activeWorktreeId,
      branchName,
      compareBaseRef,
      isFolder,
      reviewCompareBase,
      worktreePath
    ]
  )

  const clearBranchComparePollTimer = useCallback((): void => {
    if (branchComparePollTimerRef.current !== null) {
      clearTimeout(branchComparePollTimerRef.current)
      branchComparePollTimerRef.current = null
    }
  }, [])

  const scheduleBranchComparePoll = useCallback((): void => {
    if (
      !activeWorktreeId ||
      !branchComparePollEnabledRef.current ||
      branchComparePollTimerRef.current !== null
    ) {
      return
    }
    const now = Date.now()
    const allowedAt = branchCompareAllowedAt(
      branchComparePacingByWorktreeRef.current.get(activeWorktreeId)
    )
    if (now >= allowedAt) {
      void startBranchCompareRef.current('interval')
      return
    }
    branchComparePollTimerRef.current = setTimeout(() => {
      branchComparePollTimerRef.current = null
      if (branchComparePollEnabledRef.current) {
        void startBranchCompareRef.current('interval')
      }
    }, allowedAt - now)
  }, [activeWorktreeId])

  const startBranchCompare = useCallback(
    async (kind: BranchCompareRefreshKind) => {
      if (kind !== 'interval') {
        clearBranchComparePollTimer()
      }
      if (branchCompareInFlightRef.current) {
        if (
          branchCompareRerunRef.current !== 'immediate' &&
          (kind !== 'interval' || branchCompareRerunRef.current === null)
        ) {
          branchCompareRerunRef.current = kind
        }
        return branchCompareRunPromiseRef.current ?? undefined
      }
      if (kind === 'interval' && activeWorktreeId) {
        const pacing = branchComparePacingByWorktreeRef.current.get(activeWorktreeId)
        if (Date.now() < branchCompareAllowedAt(pacing)) {
          scheduleBranchComparePoll()
          return
        }
      }
      clearBranchComparePollTimer()
      branchCompareInFlightRef.current = true
      const startedAt = Date.now()
      const runPromise = runWithFinally(
        // Serialize comparisons and collapse skipped ticks into one trailing refresh to bound Git subprocesses.
        () => runBranchCompare(kind),
        async () => {
          const endedAt = Date.now()
          if (activeWorktreeId) {
            // Pace the worktree this run compared, even if the panel has moved on since.
            branchComparePacingByWorktreeRef.current.set(activeWorktreeId, {
              lastRunEndedAt: endedAt,
              lastRunDurationMs: endedAt - startedAt
            })
          }
          branchCompareInFlightRef.current = false
          const rerunKind = branchCompareRerunRef.current
          branchCompareRerunRef.current = null
          const recoveryPending = branchCompareRecoveryPendingRef.current
          branchCompareRecoveryPendingRef.current = false
          if (rerunKind === 'immediate') {
            await refreshBranchCompareRef.current()
          } else if (recoveryPending) {
            await recoverBranchCompareRef.current()
          } else if (rerunKind === 'interval') {
            scheduleBranchComparePollRef.current()
          }
        }
      )
      branchCompareRunPromiseRef.current = runPromise
      await runPromise.finally(() => {
        if (branchCompareRunPromiseRef.current === runPromise) {
          branchCompareRunPromiseRef.current = null
        }
      })
    },
    [activeWorktreeId, clearBranchComparePollTimer, runBranchCompare, scheduleBranchComparePoll]
  )
  const refreshBranchCompare = useCallback(
    () => startBranchCompare('immediate'),
    [startBranchCompare]
  )
  const recoverBranchCompare = useCallback((): Promise<void> => {
    const summary = useAppStore.getState().gitBranchCompareSummaryByWorktree[activeWorktreeId ?? '']
    // Recover visible data immediately when results are missing, failed, loading, or for another base.
    if (
      summary &&
      summary.status !== 'loading' &&
      summary.status !== 'error' &&
      summary.baseRef === compareBaseRef
    ) {
      scheduleBranchComparePoll()
      return Promise.resolve()
    }
    if (branchCompareInFlightRef.current) {
      branchCompareRecoveryPendingRef.current = true
      return branchCompareRunPromiseRef.current ?? Promise.resolve()
    }
    return refreshBranchCompareRef.current()
  }, [activeWorktreeId, compareBaseRef, scheduleBranchComparePoll])
  // Publish before consumer effects, never during render where discarded renders could install callbacks.
  useEffect(() => {
    refreshBranchCompareRef.current = refreshBranchCompare
    recoverBranchCompareRef.current = recoverBranchCompare
    startBranchCompareRef.current = startBranchCompare
    scheduleBranchComparePollRef.current = scheduleBranchComparePoll
  }, [recoverBranchCompare, refreshBranchCompare, scheduleBranchComparePoll, startBranchCompare])

  // A stopped WSL distro refused this compare; once that distro runs, replace its error (STA-25107).
  useWslRefusalRecovery(wslBranchCompareRefusals, activeWorktreeId, () => {
    if (isBranchVisible && compareBaseRef && !isFolder && isWindowVisible()) {
      void refreshBranchCompareRef.current()
    }
  })

  useBranchCompareRefreshTriggers({
    activeWorktreeId,
    worktreePath,
    compareBaseRef,
    isFolder,
    isBranchVisible,
    activeGitStatusHead,
    remoteStatus,
    refreshBranchCompareRef
  })

  useEffect(() => {
    if (!activeWorktreeId || !worktreePath || !isBranchVisible || !compareBaseRef || isFolder) {
      return
    }
    // HEAD changes refresh immediately; visible polling catches base/remote changes that do not move HEAD.
    branchComparePollEnabledRef.current = true
    const stopInterval = installWindowVisibilityInterval({
      run: () => void startBranchCompareRef.current('interval'),
      runOnVisible: () => void recoverBranchCompareRef.current(),
      jitterOnVisible: true,
      slowWhileUnfocused: true,
      intervalMs: BRANCH_REFRESH_INTERVAL_MS
    })
    return () => {
      branchComparePollEnabledRef.current = false
      clearBranchComparePollTimer()
      stopInterval()
    }
  }, [
    activeWorktreeId,
    clearBranchComparePollTimer,
    compareBaseRef,
    isBranchVisible,
    isFolder,
    worktreePath
  ])

  useEffect(() => {
    // Reopening the panel can leave upstream status ready while the default is still loading.
    if (
      !activeWorktreeId ||
      defaultBaseRefPending ||
      !shouldClearBranchCompareForMissingBase({
        isFolder,
        compareBaseRef,
        remoteStatus
      })
    ) {
      return
    }
    useAppStore.getState().clearGitBranchCompare(activeWorktreeId)
  }, [activeWorktreeId, compareBaseRef, defaultBaseRefPending, isFolder, remoteStatus])

  return { refreshBranchCompare, refreshBranchCompareRef }
}
