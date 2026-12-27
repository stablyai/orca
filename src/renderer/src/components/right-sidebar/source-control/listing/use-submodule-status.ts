import { useCallback, useEffect, useRef, useState } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'
import { isWslDistroNotRunningRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  sourceControlConnectionId,
  useSourceControlScope,
  useSourceControlSectionActive
} from '../panel/worktree-scope'
import { getRuntimeGitSubmoduleStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import {
  createCoalescedPollRunner,
  type CoalescedPollRunner
} from '@/lib/source-control/refresh/coalesced-poll-runner'
import { areGitStatusEntriesEqual } from '@/store/slices/editor/git/git-status-reconciliation'
import { onUnchangedGitStatus } from '@/store/slices/editor/git/unchanged-git-status-listeners'
import { SLOW_GIT_POLL_BACKOFF } from '../sync/use-worktree-git-status-observation'
import { readGitCommandFailureMessage } from '../commit/git-command-failure-message'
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

// Equal re-reads keep state identity, so unchanged polls do not re-render the panel.
function isSameSubmoduleStatus(
  previous: SubmoduleStatusState,
  next: SubmoduleStatusState
): boolean {
  if (previous.status === 'loaded' && next.status === 'loaded') {
    return (
      previous.error === next.error &&
      previous.didHitLimit === next.didHitLimit &&
      areGitStatusEntriesEqual(previous.entries, next.entries)
    )
  }
  return previous.status === 'error' && next.status === 'error' && previous.error === next.error
}

/** Show the rows a failed read still returned, else `previous`, beside its error. Omit `previous` when the working rows were read. */
function failedSubmoduleStatus(
  previous: SubmoduleStatusState | undefined,
  result: Pick<GitStatusResult, 'entries' | 'didHitLimit'>,
  error: string
): SubmoduleStatusState {
  const shown = result.entries.length === 0 && previous?.status === 'loaded' ? previous : result
  return shown.entries.length === 0
    ? { status: 'error', error }
    : { status: 'loaded', entries: shown.entries, didHitLimit: shown.didHitLimit, error }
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
  const nextRequestId = useRef(0)
  const settledRequestIds = useRef(new Map<string, number>())
  // Returning to the same path after a switch starts a new set of reads.
  const [submoduleStatusStore, setSubmoduleStatusStore] = useState<{
    scope: { key: string }
    byKey: Record<string, SubmoduleStatusState>
  }>(() => ({ scope: { key: submoduleStatusScopeKey }, byKey: {} }))
  const { scope: statusScope, byKey: submoduleStatusByKey } = submoduleStatusStore
  // Reset during render so host/worktree switches cannot paint the prior expansion.
  if (statusScope.key !== submoduleStatusScopeKey) {
    setSubmoduleStatusStore({ scope: { key: submoduleStatusScopeKey }, byKey: {} })
    setExpandedSubmoduleKeys(new Set())
  }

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
      const requestId = ++nextRequestId.current
      // Retain loaded children during poll refreshes to avoid flashing a loading placeholder.
      setSubmoduleStatusStore((prev) =>
        prev.scope !== statusScope || prev.byKey[expansionKey]
          ? prev
          : {
              ...prev,
              byKey: { ...prev.byKey, [expansionKey]: { status: 'loading' } }
            }
      )
      const settle = (
        resolve: (previous: SubmoduleStatusState | undefined) => SubmoduleStatusState
      ): void => {
        // Compare with the last result, so polls slower than the refresh interval still make progress.
        if ((settledRequestIds.current.get(expansionKey) ?? 0) > requestId) {
          return
        }
        settledRequestIds.current.set(expansionKey, requestId)
        setSubmoduleStatusStore((prev) => {
          if (prev.scope !== statusScope) {
            return prev
          }
          const current = prev.byKey[expansionKey]
          const next = resolve(current)
          return current && isSameSubmoduleStatus(current, next)
            ? prev
            : { ...prev, byKey: { ...prev.byKey, [expansionKey]: next } }
        })
      }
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
        const { entries: innerEntries, didHitLimit, readError, submoduleRangeReadError } = result
        const error = readError ?? submoduleRangeReadError
        settle((previous) =>
          error === undefined
            ? { status: 'loaded', entries: innerEntries, didHitLimit }
            : failedSubmoduleStatus(readError === undefined ? undefined : previous, result, error)
        )
      } catch (error) {
        const message = readGitCommandFailureMessage(error) ?? String(error)
        settle((previous) =>
          // A poll refused for a stopped WSL distro keeps the children already shown.
          previous?.status === 'loaded' && isWslDistroNotRunningRefusal(error)
            ? previous
            : failedSubmoduleStatus(previous, { entries: [] }, message)
        )
      }
    },
    [activeRepoTarget, activeWorktreeId, scope, statusScope, worktreePath]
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

  useRefreshExpandedSubmodules(
    activeWorktreeId,
    entries,
    expandedSubmoduleKeys,
    fetchSubmoduleStatus,
    sectionActive
  )

  return { expandedSubmoduleKeys, submoduleStatusByKey, toggleSubmodule }
}

function useRefreshExpandedSubmodules(
  worktreeId: string | null | undefined,
  entries: readonly GitStatusEntry[],
  expandedSubmoduleKeys: ReadonlySet<string>,
  fetchSubmoduleStatus: (key: string) => Promise<void>,
  sectionActive: boolean
) {
  const readersRef = useRef(new Map<string, CoalescedPollRunner>())
  useEffect(() => {
    const readers = readersRef.current
    return () => {
      for (const reader of readers.values()) {
        reader.dispose()
      }
      readers.clear()
    }
  }, [fetchSubmoduleStatus])

  // Refresh expanded children on every accepted parent status; collapsed submodules incur no Git work.
  useEffect(() => {
    const readers = readersRef.current
    const shownKeys = new Set(
      sectionActive && expandedSubmoduleKeys.size > 0
        ? entries
            .filter(isExpandableSubmoduleEntry)
            .map(getSubmoduleExpansionKey)
            .filter((expansionKey) => expandedSubmoduleKeys.has(expansionKey))
        : []
    )
    for (const [expansionKey, reader] of readers) {
      if (!shownKeys.has(expansionKey)) {
        reader.dispose()
        readers.delete(expansionKey)
      }
    }
    if (shownKeys.size === 0) {
      return
    }
    const refresh = (): void => {
      for (const expansionKey of shownKeys) {
        let reader = readers.get(expansionKey)
        if (!reader) {
          reader = createCoalescedPollRunner(() => fetchSubmoduleStatus(expansionKey), {
            slowTaskBackoff: SLOW_GIT_POLL_BACKOFF
          })
          readers.set(expansionKey, reader)
        }
        reader.run()
      }
    }
    refresh()
    // The parent row stays equal while inner files change, so equal reads refresh the children too.
    return worktreeId ? onUnchangedGitStatus(worktreeId, refresh) : undefined
  }, [expandedSubmoduleKeys, entries, fetchSubmoduleStatus, sectionActive, worktreeId])
}
