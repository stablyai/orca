import { useCallback, useEffect, useState } from 'react'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { isWslDistroNotRunningRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  sourceControlConnectionId,
  useSourceControlScope,
  useSourceControlSectionActive
} from '../panel/worktree-scope'
import { getRuntimeGitSubmoduleStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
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

const subscribeNoStatusReads = (): (() => void) => () => {}

// Equal re-reads keep state identity so unchanged parent polls do not rebuild child rows.
function isSameSubmoduleStatus(a: SubmoduleStatusState, b: SubmoduleStatusState): boolean {
  if (a.status === 'loaded' && b.status === 'loaded') {
    return (
      Boolean(a.didHitLimit) === Boolean(b.didHitLimit) &&
      areGitStatusEntriesEqual(a.entries, b.entries)
    )
  }
  if (a.status === 'error' && b.status === 'error') {
    return a.error === b.error
  }
  return a.status === 'loading' && b.status === 'loading'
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
      const publish = (next: SubmoduleStatusState, keepLoaded = false): void =>
        setSubmoduleStatusStore((prev) => {
          const previous = prev.byKey[expansionKey]
          return prev.scope !== scopeAtStart ||
            (keepLoaded && previous?.status === 'loaded') ||
            (previous && isSameSubmoduleStatus(previous, next))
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
        // A failed read resolves with empty entries, which must not read as a clean submodule.
        if (result.readError !== undefined) {
          throw new Error(result.readError)
        }
        publish({
          status: 'loaded',
          entries: result.entries,
          ...(result.didHitLimit ? { didHitLimit: true } : {})
        })
      } catch (error) {
        publish(
          { status: 'error', error: error instanceof Error ? error.message : String(error) },
          // A poll refused for a stopped WSL distro keeps the children already shown.
          isWslDistroNotRunningRefusal(error)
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

  // Parent status cannot fingerprint inner edits, so re-read expanded children after every accepted parent read.
  const statusReadRevision = useAppViewExternalStore(
    sectionActive && expandedSubmoduleKeys.size > 0
      ? subscribeGitStatusReadRevision
      : subscribeNoStatusReads,
    () => (activeWorktreeId ? getGitStatusReadRevision(activeWorktreeId) : 0)
  )

  // Collapsed submodules incur no Git work.
  useEffect(() => {
    if (!sectionActive) {
      return
    }
    const visibleExpandableKeys = new Set(
      entries.filter(isExpandableSubmoduleEntry).map(getSubmoduleExpansionKey)
    )
    for (const expansionKey of expandedSubmoduleKeys) {
      if (visibleExpandableKeys.has(expansionKey)) {
        void fetchSubmoduleStatus(expansionKey)
      }
    }
  }, [expandedSubmoduleKeys, entries, fetchSubmoduleStatus, sectionActive, statusReadRevision])

  return { expandedSubmoduleKeys, submoduleStatusByKey, toggleSubmodule }
}
