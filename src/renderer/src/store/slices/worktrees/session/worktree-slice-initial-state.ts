import { NO_ACTIVITY_STAMPS } from './workspace-activity-stamps'
import type { WorktreeSlice } from '../worktree-slice-contract'

export const worktreeSliceInitialState: Pick<
  WorktreeSlice,
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'worktreeCatalogVersionByRepoHost'
  | 'worktreeCatalogAuthorityByRepoHost'
  | 'hasAppliedWorktreeListing'
  | 'pendingSidebarParents'
  | 'worktreeLineageById'
  | 'workspaceLineageByChildKey'
  | 'crossStoreLineageByStoreKey'
  | 'ownLineageInstallationId'
  | 'activeWorktreeId'
  | 'activeWorkspaceKey'
  | 'activeWorkspaceExecutionHostId'
  | 'pendingWorktreeCreations'
  | 'activePendingCreationId'
  | 'renamingWorktreeId'
  | 'deleteStateByWorktreeId'
  | 'baseStatusByWorktreeId'
  | 'remoteBranchConflictByWorktreeId'
  | 'sortEpoch'
  | 'settledSortEpoch'
  | 'sortOrderEpoch'
  | 'everActivatedWorktreeIds'
  | 'lastVisitedAtByWorktreeId'
  | 'worktreeActivityStamps'
  | 'folderActivityStamps'
  | 'hasHydratedWorktreePurge'
  | 'startupWorktreeRefreshCompleted'
  | 'startupLocalProjectsRead'
  | 'startupSessionHydrated'
> = {
  worktreesByRepo: {},
  detectedWorktreesByRepo: {},
  worktreeCatalogVersionByRepoHost: {},
  worktreeCatalogAuthorityByRepoHost: {},
  hasAppliedWorktreeListing: false,
  pendingSidebarParents: new Map(),
  worktreeLineageById: {},
  workspaceLineageByChildKey: {},
  crossStoreLineageByStoreKey: {},
  ownLineageInstallationId: undefined,
  activeWorktreeId: null,
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: null,
  pendingWorktreeCreations: {},
  activePendingCreationId: null,
  renamingWorktreeId: null,
  deleteStateByWorktreeId: {},
  baseStatusByWorktreeId: {},
  remoteBranchConflictByWorktreeId: {},
  sortEpoch: 0,
  settledSortEpoch: 0,
  sortOrderEpoch: 0,
  everActivatedWorktreeIds: new Set<string>(),
  lastVisitedAtByWorktreeId: {},
  worktreeActivityStamps: NO_ACTIVITY_STAMPS,
  folderActivityStamps: NO_ACTIVITY_STAMPS,
  hasHydratedWorktreePurge: false,
  startupWorktreeRefreshCompleted: false,
  startupLocalProjectsRead: false,
  startupSessionHydrated: false
}
