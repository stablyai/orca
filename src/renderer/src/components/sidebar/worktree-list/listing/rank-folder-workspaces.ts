import type { AppState } from '@/store/types'
import {
  withFolderActivityStamps,
  withWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getFolderWorkspaceSortRow,
  orderFolderWorkspaces
} from '../../../../../../shared/sidebar-list/folders/folder-workspace-order'
import { rankWorktreesForSort } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import type { WorkspaceSortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { windowSmartSortSources } from './window-smart-sort-sources'

// Folder workspaces belong to no repo, so Project order falls back to their names.
const NO_REPOS = new Map<string, Repo>()

/** Folder workspaces' host identities in the Sort by order worktrees follow, from live window state. */
export function rankFolderWorkspaces(
  folderWorkspaces: readonly FolderWorkspace[],
  sortBy: WorkspaceSortBy,
  state: AppState
): string[] {
  return rankWorktreesForSort({
    worktrees: withWorkspaceActivityStamps(folderWorkspaces.map(getFolderWorkspaceSortRow), state),
    sortBy,
    // Their sortOrder is a creation time, never a saved Smart order to start from.
    latched: true,
    repoMap: NO_REPOS,
    now: Date.now(),
    sources: windowSmartSortSources(state)
  }).sorted.map(getWorktreeHostIdentity)
}

/** Folder workspaces in Sort by order; under Recent project order, with the live stamps that rank their groups. */
export function folderWorkspacesForRows(
  folderWorkspaces: readonly FolderWorkspace[],
  state: AppState
): readonly FolderWorkspace[] {
  const ordered = orderFolderWorkspaces(
    folderWorkspaces,
    rankFolderWorkspaces(folderWorkspaces, state.sortBy, state)
  )
  return state.projectOrderBy === 'recent' ? withFolderActivityStamps(ordered, state) : ordered
}
