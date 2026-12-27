import { useCallback, useEffect, useRef, useState } from 'react'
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
  // Parent status refreshes invalidate expanded children so inner changes stay current.
  entries: readonly GitStatusEntry[]
}

export type UseSourceControlSubmoduleStatusResult = {
  expandedSubmoduleKeys: Set<string>
  submoduleStatusByKey: Record<string, SubmoduleStatusState>
  toggleSubmodule: (entry: Pick<GitStatusEntry, 'area' | 'path'>) => void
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
  // Returning to the same path after a switch starts a new set of reads.
  const [submoduleStatusStore, setSubmoduleStatusStore] = useState<{
    scope: { key: string }
    byKey: Record<string, SubmoduleStatusState & { requestId: number }>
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
              byKey: { ...prev.byKey, [expansionKey]: { status: 'loading', requestId } }
            }
      )
      const settle = (result: SubmoduleStatusState, keepLoaded = false): void => {
        setSubmoduleStatusStore((prev) => {
          const current = prev.byKey[expansionKey]
          // Compare with the last result, so polls slower than the refresh interval still make progress.
          if (prev.scope !== statusScope || (current && current.requestId > requestId)) {
            return prev
          }
          const next = keepLoaded && current?.status === 'loaded' ? current : result
          return {
            ...prev,
            byKey: { ...prev.byKey, [expansionKey]: { ...next, requestId } }
          }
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
        settle({
          status: 'loaded',
          entries: result.entries,
          ...(result.didHitLimit ? { didHitLimit: true } : {})
        })
      } catch (error) {
        // A poll refused for a stopped WSL distro keeps the children already shown.
        settle(
          { status: 'error', error: readGitCommandFailureMessage(error) ?? String(error) },
          isWslDistroNotRunningRefusal(error)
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

  useRefreshExpandedSubmodules(entries, expandedSubmoduleKeys, fetchSubmoduleStatus, sectionActive)

  return { expandedSubmoduleKeys, submoduleStatusByKey, toggleSubmodule }
}

function useRefreshExpandedSubmodules(
  entries: readonly GitStatusEntry[],
  expandedSubmoduleKeys: ReadonlySet<string>,
  fetchSubmoduleStatus: (key: string) => Promise<void>,
  sectionActive: boolean
) {
  // Refresh expanded children when parent entries change; collapsed submodules incur no Git work.
  useEffect(() => {
    if (!sectionActive || expandedSubmoduleKeys.size === 0) {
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
  }, [expandedSubmoduleKeys, entries, fetchSubmoduleStatus, sectionActive])
}
