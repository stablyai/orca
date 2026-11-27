import { useCallback, useEffect, useRef, useState } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison,
  resolveRuntimePath
} from '../../../../../../shared/file-access/cross-platform-path'
import { isWslDistroNotRunningRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  sourceControlConnectionId,
  useSourceControlScope,
  useSourceControlSectionActive
} from '../panel/worktree-scope'
import { getRuntimeGitSubmoduleStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import {
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '@/runtime/files/watching/worktree-file-change-event'
import { useAppStore } from '@/store/index'
import { areGitStatusEntriesEqual } from '@/store/slices/editor/git/git-status-reconciliation'
import {
  getGitStatusReadRevision,
  subscribeGitStatusReadRevision
} from '@/store/slices/editor/git/git-status-read-revision'
import {
  getSubmoduleExpansionKey,
  isExpandableSubmoduleEntry,
  parseSubmoduleExpansionKey,
  type SubmoduleStatusState
} from './submodule-expansion'

export type UseSourceControlSubmoduleStatusInput = {
  activeWorktreeId: string | null | undefined
  worktreePath: string | null
  activeRepoTarget: RuntimeClientTarget | null
  entries: readonly GitStatusEntry[]
}

export type UseSourceControlSubmoduleStatusResult = {
  expandedSubmoduleKeys: Set<string>
  submoduleStatusByKey: Record<string, SubmoduleStatusState>
  toggleSubmodule: (entry: Pick<GitStatusEntry, 'area' | 'path'>) => void
}

// Equal re-reads keep state identity so unchanged parent polls do not rebuild child rows.
function isSameSubmoduleStatus(a: SubmoduleStatusState, b: SubmoduleStatusState): boolean {
  if (a.status === 'loaded' && b.status === 'loaded') {
    return (
      Boolean(a.didHitLimit) === Boolean(b.didHitLimit) &&
      a.error === b.error &&
      areGitStatusEntriesEqual(a.entries, b.entries)
    )
  }
  if (a.status === 'error' && b.status === 'error') {
    return a.error === b.error
  }
  return a.status === 'loading' && b.status === 'loading'
}

/** Keep rows a failed read still returned (moved-gitlink range) or the last shown ones beside the error. */
function withReadError(
  previous: SubmoduleStatusState | undefined,
  result: Pick<GitStatusResult, 'entries' | 'didHitLimit'>,
  error: string
): SubmoduleStatusState {
  const shown = result.entries.length > 0 || previous?.status !== 'loaded' ? result : previous
  return shown.entries.length > 0
    ? {
        status: 'loaded',
        entries: shown.entries,
        ...(shown.didHitLimit ? { didHitLimit: true } : {}),
        error
      }
    : { status: 'error', error }
}

/** Load inner status only for expanded submodules so parent polling never recurses. */
export function useSourceControlSubmoduleStatus(
  input: UseSourceControlSubmoduleStatusInput
): UseSourceControlSubmoduleStatusResult {
  const scope = useSourceControlScope()
  const sectionActive = useSourceControlSectionActive()
  const { activeWorktreeId, worktreePath, activeRepoTarget, entries } = input
  const [expandedSubmoduleKeys, setExpandedSubmoduleKeys] = useState<Set<string>>(() => new Set())
  const activeRuntimeRouteKey =
    activeRepoTarget?.kind === 'environment' ? activeRepoTarget.environmentId : ''
  const activeConnectionRouteKey = sourceControlConnectionId(scope, activeWorktreeId ?? null) ?? ''
  const submoduleStatusScopeKey = `${activeConnectionRouteKey}\0${activeRuntimeRouteKey}\0${activeWorktreeId ?? ''}\0${worktreePath ?? ''}`
  // Store scope with results so late previous-host/worktree updates can no-op without render-time refs.
  const [submoduleStatusStore, setSubmoduleStatusStore] = useState<{
    scope: string
    byKey: Record<string, SubmoduleStatusState>
  }>(() => ({ scope: submoduleStatusScopeKey, byKey: {} }))
  // Reset during render so host/worktree switches cannot paint the prior expansion.
  if (submoduleStatusStore.scope !== submoduleStatusScopeKey) {
    setSubmoduleStatusStore({ scope: submoduleStatusScopeKey, byKey: {} })
    setExpandedSubmoduleKeys(new Set())
  }
  const submoduleStatusByKey = submoduleStatusStore.byKey
  // Edited expanded submodules wait here for the next accepted parent status read.
  const pendingRereadKeys = useRef(new Set<string>())

  const fetchSubmoduleStatus = useCallback(
    async (expansionKey: string): Promise<void> => {
      if (!worktreePath) {
        return
      }
      const parsed = parseSubmoduleExpansionKey(expansionKey)
      if (!parsed) {
        return
      }
      const { area, path: submodulePath } = parsed
      const scopeAtStart = submoduleStatusScopeKey
      // Retain loaded children during poll refreshes to avoid flashing a loading placeholder.
      setSubmoduleStatusStore((prev) =>
        prev.scope !== scopeAtStart || prev.byKey[expansionKey]
          ? prev
          : {
              ...prev,
              byKey: { ...prev.byKey, [expansionKey]: { status: 'loading' } }
            }
      )
      const publish = (
        resolve: (previous: SubmoduleStatusState | undefined) => SubmoduleStatusState
      ): void =>
        setSubmoduleStatusStore((prev) => {
          if (prev.scope !== scopeAtStart) {
            return prev
          }
          const previous = prev.byKey[expansionKey]
          const next = resolve(previous)
          return previous && isSameSubmoduleStatus(previous, next)
            ? prev
            : { ...prev, byKey: { ...prev.byKey, [expansionKey]: next } }
        })
      try {
        const connectionId = sourceControlConnectionId(scope, activeWorktreeId ?? null)
        const result = await getRuntimeGitSubmoduleStatus(
          {
            // Use the repo owner like the rest of the panel.
            target: requireGitOwnerTarget(activeRepoTarget),
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId
          },
          submodulePath,
          area
        )
        const { readError } = result
        if (readError !== undefined) {
          // A failed read resolves with empty entries, which must not read as a clean submodule.
          publish((previous) => withReadError(previous, result, readError))
          return
        }
        publish(() => ({
          status: 'loaded',
          entries: result.entries,
          ...(result.didHitLimit ? { didHitLimit: true } : {})
        }))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        publish((previous) =>
          // A poll refused for a stopped WSL distro keeps the children already shown.
          previous?.status === 'loaded' && isWslDistroNotRunningRefusal(error)
            ? previous
            : withReadError(previous, { entries: [] }, message)
        )
      }
    },
    [activeRepoTarget, activeWorktreeId, scope, submoduleStatusScopeKey, worktreePath]
  )

  const toggleSubmodule = useCallback((entry: Pick<GitStatusEntry, 'area' | 'path'>) => {
    const expansionKey = getSubmoduleExpansionKey(entry)
    setExpandedSubmoduleKeys((prev) => {
      const next = new Set(prev)
      if (next.has(expansionKey)) {
        next.delete(expansionKey)
      } else {
        next.add(expansionKey)
      }
      return next
    })
  }, [])

  // Collapsed submodules incur no Git work.
  useEffect(() => {
    if (!sectionActive) {
      return
    }
    const pending = pendingRereadKeys.current
    const visibleExpandedKeys = entries
      .filter(isExpandableSubmoduleEntry)
      .map(getSubmoduleExpansionKey)
      .filter((expansionKey) => expandedSubmoduleKeys.has(expansionKey))
    for (const expansionKey of visibleExpandedKeys) {
      pending.delete(expansionKey)
      void fetchSubmoduleStatus(expansionKey)
    }
    if (visibleExpandedKeys.length === 0 || !activeWorktreeId || !worktreePath) {
      return
    }
    // Staged children read parent HEAD/index gitlinks, which no worktree file event covers.
    const innerRootMatchers = new Map<string, (normalizedPath: string) => boolean>()
    for (const expansionKey of visibleExpandedKeys) {
      const parsed = parseSubmoduleExpansionKey(expansionKey)
      if (parsed && parsed.area !== 'staged') {
        innerRootMatchers.set(
          expansionKey,
          createNormalizedPathInsideOrEqualMatcher(resolveRuntimePath(worktreePath, parsed.path))
        )
      }
    }
    const normalizedWorktreePath = normalizeRuntimePathForComparison(worktreePath)
    const markEditedSubmodules = ({ detail }: CustomEvent<WorktreeFileChangeEventDetail>): void => {
      const unmarked = new Map(innerRootMatchers)
      for (const expansionKey of pending) {
        unmarked.delete(expansionKey)
      }
      // Watcher storms can carry thousands of paths; stop once every expanded submodule is marked.
      if (
        unmarked.size === 0 ||
        normalizeRuntimePathForComparison(detail.payload.worktreePath) !== normalizedWorktreePath
      ) {
        return
      }
      for (const event of detail.payload.events) {
        if (event.isDirectory === true && event.kind !== 'overflow') {
          continue
        }
        const changedPath =
          event.kind === 'overflow' ? null : normalizeRuntimePathForComparison(event.absolutePath)
        for (const [expansionKey, isInsideSubmodule] of unmarked) {
          if (changedPath === null || isInsideSubmodule(changedPath)) {
            pending.add(expansionKey)
            unmarked.delete(expansionKey)
          }
        }
        if (unmarked.size === 0) {
          return
        }
      }
    }
    // Parent status cannot fingerprint inner edits, so edited children re-read at the parent read cadence.
    let seenRevision = getGitStatusReadRevision(activeWorktreeId)
    let seenEntries = useAppStore.getState().gitStatusByWorktree[activeWorktreeId]
    const rereadPendingSubmodules = (): void => {
      const revision = getGitStatusReadRevision(activeWorktreeId)
      if (revision === seenRevision) {
        return
      }
      seenRevision = revision
      const currentEntries = useAppStore.getState().gitStatusByWorktree[activeWorktreeId]
      if (currentEntries !== seenEntries) {
        // New parent entries re-run this effect, which re-reads every expanded submodule.
        seenEntries = currentEntries
        return
      }
      for (const expansionKey of visibleExpandedKeys) {
        if (pending.delete(expansionKey)) {
          void fetchSubmoduleStatus(expansionKey)
        }
      }
    }
    if (innerRootMatchers.size > 0) {
      window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, markEditedSubmodules)
    }
    const unsubscribe = subscribeGitStatusReadRevision(rereadPendingSubmodules)
    return () => {
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, markEditedSubmodules)
      unsubscribe()
    }
  }, [
    activeWorktreeId,
    expandedSubmoduleKeys,
    entries,
    fetchSubmoduleStatus,
    sectionActive,
    worktreePath
  ])

  return { expandedSubmoduleKeys, submoduleStatusByKey, toggleSubmodule }
}
