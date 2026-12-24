import { NO_ACTIVITY_STAMPS } from './workspace-activity-stamps'
import type { WorktreeSlice } from '../worktree-slice-contract'

export const worktreeSliceInitialState: Pick<
  WorktreeSlice,
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'worktreeCatalogVersionByRepoHost'
  | 'worktreeCatalogAuthorityByRepoHost'
  | 'pendingSidebarParents'
  | 'worktreeLineageById'
  | 'workspaceLineageByChildKey'
  | 'crossStoreLineageByStoreKey'
  | 'ownLineageInstallationId'
  | 'activeWorktreeId'
  | 'activeWorkspaceKey'
  | 'activeWorkspaceExecutionHostId'
  | 'skipStartupRecoveryForWorktreeId'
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
  | 'startupSessionHydrated'
> = {
  worktreesByRepo: {},
  detectedWorktreesByRepo: {},
  worktreeCatalogVersionByRepoHost: {},
  worktreeCatalogAuthorityByRepoHost: {},
  pendingSidebarParents: new Map(),
  worktreeLineageById: {},
  workspaceLineageByChildKey: {},
  crossStoreLineageByStoreKey: {},
  ownLineageInstallationId: undefined,
  activeWorktreeId: null,
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: null,
  skipStartupRecoveryForWorktreeId: null,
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
  startupSessionHydrated: false
}
