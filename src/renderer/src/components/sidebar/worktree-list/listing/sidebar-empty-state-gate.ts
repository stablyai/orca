/** Count folder workspaces too; active filters must not replace surviving rows with an empty state. */
export function shouldFiltersHideAllRows(counts: {
  hasFilters: boolean
  visibleWorktreeCount: number
  visibleFolderWorkspaceCount: number
  placeholderRepoCount: number
  importedWorktreeCardCount: number
}): boolean {
  return (
    counts.hasFilters &&
    counts.visibleWorktreeCount === 0 &&
    counts.visibleFolderWorkspaceCount === 0 &&
    counts.placeholderRepoCount === 0 &&
    counts.importedWorktreeCardCount === 0
  )
}

/** Why: before anything is listed, zero rows means "still loading", not "filters hid everything". */
export function shouldShowClearFilters(state: {
  hasFilters: boolean
  startupListingCompleted: boolean
  listedRepoCount: number
}): boolean {
  return state.hasFilters && (state.startupListingCompleted || state.listedRepoCount > 0)
}
