import { useCallback, useEffect } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  isFileSearchResultOwnerCurrent,
  type FileSearchResultOwner
} from '@/lib/files/search/file-search-result-owner'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'

export function resolveFileSearchTargetFromState(
  state: WorktreeRuntimeOwnerState,
  activeWorktreeId: string | null,
  scopedHostId?: ExecutionHostId
): {
  activeWorktreeId: string | null
  scopedHostId: ExecutionHostId | undefined
  runtimeEnvironmentId: string | null
  executionHostId: ExecutionHostId
  ownerIsTwin: boolean
} {
  return {
    activeWorktreeId,
    scopedHostId,
    runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(
      state,
      activeWorktreeId,
      scopedHostId
    ),
    executionHostId: getExecutionHostIdForWorktree(state, activeWorktreeId, scopedHostId),
    // A workspace published by two hosts has no unambiguous search owner unless scoped to one host.
    ownerIsTwin: isTwinWorkspace(state, activeWorktreeId, scopedHostId)
  }
}

export function useFileSearchTarget(activeWorktreeId: string | null) {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
  return useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((state) => resolveFileSearchTargetFromState(state, activeWorktreeId, scopedHostId))
  )
}

export type FileSearchTarget = ReturnType<typeof useFileSearchTarget>

export function useFileSearchScope({
  target,
  worktreePath,
  cancelPendingSearch,
  updateActiveSearchState
}: {
  target: FileSearchTarget
  worktreePath: string | null
  cancelPendingSearch: () => void
  updateActiveSearchState: (updates: { results: null; resultOwner: null; error: null }) => void
}) {
  const { activeWorktreeId, runtimeEnvironmentId, executionHostId } = target
  const isCurrentOwner = useCallback(
    (owner: FileSearchResultOwner | null | undefined) =>
      isFileSearchResultOwnerCurrent(
        owner,
        activeWorktreeId,
        worktreePath,
        runtimeEnvironmentId,
        executionHostId
      ),
    [activeWorktreeId, worktreePath, runtimeEnvironmentId, executionHostId]
  )
  useEffect(() => {
    if (activeWorktreeId) {
      const saved = useAppStore.getState().fileSearchStateByWorktree[activeWorktreeId]
      if ((saved?.results || saved?.error) && !isCurrentOwner(saved.resultOwner)) {
        cancelPendingSearch()
        updateActiveSearchState({ results: null, resultOwner: null, error: null })
      }
    }
  }, [activeWorktreeId, isCurrentOwner, updateActiveSearchState, cancelPendingSearch])
  return isCurrentOwner
}
