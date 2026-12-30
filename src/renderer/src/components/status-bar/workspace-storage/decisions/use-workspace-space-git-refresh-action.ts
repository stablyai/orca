import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { useAppStore } from '../../../../store/index'
import { getWorkspaceSpaceWorktreeRecord } from './workspace-space-decision-inputs'
import type { WorkspaceSpaceGitStatus } from './workspace-space-decision-details'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { useCallback } from 'react'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'
import {
  getRepoDialableSshTargetId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { findRepoOfWorktree } from '../../../../store/repos/repo-host-identity'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import type { useWorkspaceSpaceManagerBindings } from '../manager/use-workspace-space-manager-bindings'
import { translate } from '@/i18n/i18n'

type WorkspaceSpaceManagerBindings = ReturnType<typeof useWorkspaceSpaceManagerBindings>

function countChangedFiles(entries: readonly { path: string }[]): number {
  if (entries.length < 2) {
    return entries.length
  }
  const paths = new Set<string>()
  for (const entry of entries) {
    paths.add(entry.path)
  }
  return paths.size
}

export function useWorkspaceSpaceGitRefreshAction(bindings: WorkspaceSpaceManagerBindings) {
  const {
    analysis,
    gitStatusByWorktreeIdentityRef,
    gitStatusScanGenerationRef,
    gitStatusRequests: gitStatusRequestsRef,
    setGitStatusByWorktreeIdentity,
    setGitRefreshStateByWorktreeId
  } = bindings

  const refreshWorkspaceGitStatus = useCallback(
    (worktree: WorkspaceSpaceWorktree, retryFailed = false): Promise<void> => {
      const identity = getWorkspaceSpaceWorktreeIdentity(worktree)
      const scanGeneration = analysis?.scannedAt ?? null
      const requestKey = `${String(scanGeneration)}:${identity}`
      const { repos, worktreesByRepo } = useAppStore.getState()
      const prior = gitStatusRequestsRef.current.get(requestKey)
      const cached = gitStatusByWorktreeIdentityRef.current.get(identity)
      if (
        (cached?.scanGeneration === scanGeneration && cached.changedFileCount !== null) ||
        prior?.phase === 'pending' ||
        (prior?.phase === 'failed' && !retryFailed)
      ) {
        return Promise.resolve()
      }
      const hostId =
        worktree.executionHostId ?? (worktree.isRemote ? undefined : LOCAL_EXECUTION_HOST_ID)
      const owner =
        hostId &&
        findRepoOfWorktree(getIndexedReposById(repos, worktree.repoId), {
          hostId,
          repoId: worktree.repoId
        })
      if (owner ? isFolderRepo(owner) : prior?.phase === 'missing-owner') {
        return Promise.resolve()
      }
      const record = worktree.isMainWorktree
        ? getWorkspaceSpaceWorktreeRecord(worktreesByRepo, worktree)
        : undefined
      const checkout = worktree.isMainWorktree
        ? { worktree, branch: record?.branch, head: record?.head, instanceId: record?.instanceId }
        : undefined
      const request = { phase: 'pending' as const, checkout }
      gitStatusRequestsRef.current.set(requestKey, request)
      function saveStatus(status: WorkspaceSpaceGitStatus | null, error: string | null) {
        if (
          gitStatusScanGenerationRef.current !== scanGeneration ||
          gitStatusRequestsRef.current.get(requestKey) !== request
        ) {
          return
        }
        if (status) {
          if (checkout) {
            gitStatusRequestsRef.current.set(requestKey, { phase: 'ready', checkout })
          } else {
            gitStatusRequestsRef.current.delete(requestKey)
          }
          const nextStatus = new Map(gitStatusByWorktreeIdentityRef.current)
          nextStatus.set(identity, status)
          gitStatusByWorktreeIdentityRef.current = nextStatus
          setGitStatusByWorktreeIdentity(nextStatus)
        } else {
          gitStatusRequestsRef.current.set(requestKey, {
            phase: owner ? 'failed' : 'missing-owner',
            checkout
          })
        }
        setGitRefreshStateByWorktreeId((current) => ({
          ...current,
          [identity]: { isRefreshing: false, error }
        }))
      }

      // A legacy remote row without a host id must never read local Git state.
      const ownerTarget = worktree.executionHostId
        ? ipcOrRuntimeTargetForHostId(worktree.executionHostId)
        : worktree.isRemote
          ? null
          : ({ kind: 'local' } as const)

      if (!owner || !ownerTarget) {
        saveStatus(
          null,
          translate(
            'auto.components.status.bar.workspaceSpaceGitRefresh.ownerUnavailable',
            'Workspace owner is no longer available'
          )
        )
        return Promise.resolve()
      }

      setGitRefreshStateByWorktreeId((current) => ({
        ...current,
        [identity]: { isRefreshing: true, error: null }
      }))

      // Local cancellation is best effort. A stalled host must release its slot for the next scan.
      const controller = new AbortController()
      const { signal } = controller
      const timeout = setTimeout(
        () => controller.abort(new DOMException('Signal timed out', 'TimeoutError')),
        60_000
      )
      const read = getRuntimeGitStatus(
        {
          target: ownerTarget,
          worktreeId: worktree.worktreeId,
          worktreePath: worktree.path,
          connectionId: getRepoDialableSshTargetId(owner) ?? undefined
        },
        {
          includeLineStats: false,
          includeUpstreamStatus: worktree.isMainWorktree,
          origin: 'workspace-storage',
          admissionTier: 'background',
          signal: ownerTarget.kind === 'local' ? signal : undefined
        }
      )
      return waitForPromiseWithSignal(read, signal)
        .then((status) => {
          if (gitStatusScanGenerationRef.current !== scanGeneration) {
            return
          }
          if (status.readError !== undefined) {
            saveStatus(null, status.readError)
            return
          }
          saveStatus(
            {
              scanGeneration,
              checkout,
              head: status.head,
              branch: status.branch ?? (status.head ? '' : undefined),
              upstreamStatus: status.upstreamStatus,
              didHitLimit: status.didHitLimit,
              changedFileCount: countChangedFiles(status.entries),
              entries: worktree.isMainWorktree ? undefined : status.entries
            },
            null
          )
        })
        .catch((error: unknown) => saveStatus(null, errorMessage(error)))
        .finally(() => clearTimeout(timeout))
    },
    [
      analysis?.scannedAt,
      gitStatusByWorktreeIdentityRef,
      gitStatusScanGenerationRef,
      gitStatusRequestsRef,
      setGitRefreshStateByWorktreeId,
      setGitStatusByWorktreeIdentity
    ]
  )

  return refreshWorkspaceGitStatus
}
