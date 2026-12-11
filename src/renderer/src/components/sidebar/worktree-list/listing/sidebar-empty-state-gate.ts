import { selectFolderWorkspaces } from '../../../../store/workspaces/catalog/workspace-record-fields'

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

/** Why: before anything is listed, zero rows means "still loading", not "filters hid everything".
 * worktreesByRepo can't tell: session hydration seeds it with remote placeholders before any listing. */
export function selectHasListedWorkspaces(state: {
  startupWorktreeRefreshCompleted: boolean
  hasAppliedWorktreeListing: boolean
  folderWorkspaces: readonly unknown[]
}): boolean {
  return (
    state.startupWorktreeRefreshCompleted ||
    state.hasAppliedWorktreeListing ||
    selectFolderWorkspaces(state).length > 0
  )
}
