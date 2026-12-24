import { useCallback, useId, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { FileExplorerSearchControl } from './FileExplorerSearchPane'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'

export function useFileExplorerSearchControls(activeWorktreeId: string | null) {
  // Search results cover the tree; treat that like the old search view so hidden tree work pauses.
  const searchActive = useAppStoreKey('fileSearchStateByWorktree', (fileSearchStateByWorktree) =>
    activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId]?.active === true : false
  )
  const hasPendingSearchTrigger = useAppStoreKey(
    'fileSearchStateByWorktree',
    (fileSearchStateByWorktree) => {
      const state = activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId] : undefined
      return state?.seedRequestId !== undefined || state?.focusRequestId !== undefined
    }
  )
  const hasActiveSearchFilters = useAppStoreKey(
    'fileSearchStateByWorktree',
    (fileSearchStateByWorktree) => {
      const state = activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId] : undefined
      return Boolean(state?.includePattern.trim() || state?.excludePattern.trim())
    }
  )
  const [searchOpenState, setSearchOpenState] = useState<{
    worktreeId: string | null
    open: boolean
  }>(() => ({ worktreeId: activeWorktreeId, open: searchActive || hasPendingSearchTrigger }))
  if (searchOpenState.worktreeId !== activeWorktreeId) {
    setSearchOpenState({
      worktreeId: activeWorktreeId,
      open: searchActive || hasPendingSearchTrigger
    })
  } else if (hasPendingSearchTrigger && !searchOpenState.open) {
    setSearchOpenState({ worktreeId: activeWorktreeId, open: true })
  }
  const searchOpen =
    searchOpenState.worktreeId === activeWorktreeId
      ? searchOpenState.open || hasPendingSearchTrigger
      : searchActive || hasPendingSearchTrigger
  const searchRegionId = useId()
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  const searchControlRef = useRef<FileExplorerSearchControl>(null)
  const clearSearch = useCallback(() => searchControlRef.current?.clear(), [])
  const refreshSearch = useCallback(() => searchControlRef.current?.refresh(), [])
  const openSearch = useCallback(
    (options?: OpenExplorerSearchOptions) => {
      setSearchOpenState({ worktreeId: activeWorktreeId, open: true })
      searchControlRef.current?.open(options)
    },
    [activeWorktreeId]
  )
  const closeSearch = useCallback(
    (restoreFocus = true) => {
      setSearchOpenState({ worktreeId: activeWorktreeId, open: false })
      if (restoreFocus) {
        searchToggleRef.current?.focus({ preventScroll: true })
      }
    },
    [activeWorktreeId]
  )
  const toggleSearch = useCallback(() => {
    if (searchOpen) {
      searchControlRef.current?.clear()
      setSearchOpenState({ worktreeId: activeWorktreeId, open: false })
    } else {
      openSearch()
    }
  }, [activeWorktreeId, openSearch, searchOpen])

  return {
    searchActive,
    hasActiveSearchFilters,
    searchOpen,
    searchRegionId,
    searchToggleRef,
    searchControlRef,
    clearSearch,
    refreshSearch,
    openSearch,
    closeSearch,
    toggleSearch
  }
}
