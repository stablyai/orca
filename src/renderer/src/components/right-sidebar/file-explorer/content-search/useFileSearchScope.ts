import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store/index'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  isFileSearchResultOwnerCurrent,
  type FileSearchResultOwner
} from '@/lib/files/search/file-search-result-owner'

export function useFileSearchScope({
  activeWorktreeId,
  searchStateKey,
  worktreePath,
  cancelPendingSearch,
  updateActiveSearchState
}: {
  activeWorktreeId: string | null
  searchStateKey?: string | null
  worktreePath: string | null
  cancelPendingSearch: () => void
  updateActiveSearchState: (updates: { results: null; resultOwner: null; error: null }) => void
}) {
  const runtimeEnvironmentId = useAppStore((state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, activeWorktreeId)
  )
  const executionHostId = useAppStore((state) =>
    getExecutionHostIdForWorktree(state, activeWorktreeId)
  )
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
    const stateKey = searchStateKey ?? activeWorktreeId
    if (stateKey) {
      const saved = useAppStore.getState().fileSearchStateByWorktree[stateKey]
      if ((saved?.results || saved?.error) && !isCurrentOwner(saved.resultOwner)) {
        cancelPendingSearch()
        updateActiveSearchState({ results: null, resultOwner: null, error: null })
      }
    }
  }, [
    activeWorktreeId,
    searchStateKey,
    isCurrentOwner,
    updateActiveSearchState,
    cancelPendingSearch
  ])
  return isCurrentOwner
}
