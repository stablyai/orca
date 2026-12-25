import { createObserveTerminalGitHubPullRequestLink } from './session/worktree-terminal-reference'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import type { WorktreeSlice } from './worktree-slice-contract'
import { createWithPendingSidebarParent } from './metadata/pending-sidebar-parents'
import { worktreeSliceInitialState } from './session/worktree-slice-initial-state'
import { createFetchDetectedWorktrees } from './listing/fetch-detected-worktrees'
import { createFetchWorktrees } from './listing/fetch-worktrees'
import { createFetchAllWorktrees } from './listing/fetch-all-worktrees'
import {
  createAssignCrossStoreWorktreeParent,
  createAssignWorktreeParent,
  createFetchWorktreeLineage,
  createUpdateWorktreeLineage
} from './metadata/worktree-lineage-actions'
import { createUpdateWorktreeGitIdentity } from './metadata/worktree-git-identity-update'
import {
  createUpdateWorktreeBaseStatus,
  createUpdateWorktreeRemoteBranchConflict
} from './metadata/worktree-base-status'
import { createPrefetchWorktreeCreateBase } from './create/prefetch-worktree-create-base'
import {
  createBeginPendingWorktreeCreation,
  createRemovePendingWorktreeCreation,
  createSetActivePendingWorktreeCreation,
  createUpdatePendingWorktreeCreation
} from './create/pending-worktree-creation'
import { createRemoveWorktree } from './teardown/remove-worktree'
import {
  createClearWorktreeDeleteState,
  createMarkWorktreesDeleting,
  createMarkWorktreesQueuedForDeletion
} from './teardown/worktree-delete-state'
import { createLazyActionGroup } from './lazy-core-slice-actions'
import { createUpdateWorktreeMeta } from './metadata/update-worktree-meta'
import { createEnsureHostedReviewPushTarget } from './metadata/hosted-review-push-target-ensure'
import { createUpdateWorktreesMeta } from './metadata/update-worktrees-meta'
import {
  guardUpdateWorktreeMetaHostStatus,
  guardUpdateWorktreesMetaHostStatus
} from './metadata/foreign-host-status-guard'
import { createSetWorktreesPinnedAndReveal } from './session/worktree-pin-reveal'
import { createBumpWorktreeActivity } from './session/worktree-activity-bump'
import {
  createMarkWorktreeVisited,
  createPruneLastVisitedTimestamps,
  createSeedActiveWorktreeLastVisitedIfMissing
} from './session/worktree-visit-recency'
import { createSetActiveWorktree } from './session/set-active-worktree'
import { createSetActiveFolderWorkspace } from './session/set-active-folder-workspace'
import {
  createAllWorktrees,
  createGetKnownWorktreeById,
  createPurgeWorktreeTerminalState,
  createRemountTerminalTabForRecovery,
  createSettleTerminalTabRecovery,
  createSetRenamingWorktreeId
} from './session/worktree-slice-lookups'
import { createPurgeStaleRuntimeHostState } from './teardown/purge-stale-runtime-host-state'
import { createMigrateWorktreeIdentity } from './session/migrate-worktree-identity'

export const createWorktreeSlice: StateCreator<AppState, [], [], WorktreeSlice> = (
  set,
  get,
  api
) => ({
  ...worktreeSliceInitialState,
  withPendingSidebarParent: createWithPendingSidebarParent(set, get),
  fetchDetectedWorktrees: createFetchDetectedWorktrees(set, get),
  fetchWorktrees: createFetchWorktrees(set, get),
  fetchAllWorktrees: createFetchAllWorktrees(set, get),
  fetchWorktreeLineage: createFetchWorktreeLineage(set, get),
  updateWorktreeLineage: createUpdateWorktreeLineage(set, get),
  assignWorktreeParent: createAssignWorktreeParent(set, get),
  assignCrossStoreWorktreeParent: createAssignCrossStoreWorktreeParent(set, get, api),
  updateWorktreeGitIdentity: createUpdateWorktreeGitIdentity(set, get),
  updateWorktreeBaseStatus: createUpdateWorktreeBaseStatus(set, get),
  updateWorktreeRemoteBranchConflict: createUpdateWorktreeRemoteBranchConflict(set, get),
  prefetchWorktreeCreateBase: createPrefetchWorktreeCreateBase(set, get),
  ...createLazyWorktreeActions(set, get, api),
  beginPendingWorktreeCreation: createBeginPendingWorktreeCreation(set, get),
  updatePendingWorktreeCreation: createUpdatePendingWorktreeCreation(set, get),
  removePendingWorktreeCreation: createRemovePendingWorktreeCreation(set, get),
  setActivePendingWorktreeCreation: createSetActivePendingWorktreeCreation(set, get),
  markWorktreesDeleting: createMarkWorktreesDeleting(set, get),
  markWorktreesQueuedForDeletion: createMarkWorktreesQueuedForDeletion(set, get),
  clearWorktreeDeleteState: createClearWorktreeDeleteState(set, get),
  updateWorktreeMeta: guardUpdateWorktreeMetaHostStatus(createUpdateWorktreeMeta(set, get), get),
  ensureHostedReviewPushTarget: createEnsureHostedReviewPushTarget(set, get),
  updateWorktreesMeta: guardUpdateWorktreesMetaHostStatus(createUpdateWorktreesMeta(set, get), get),
  setWorktreesPinnedAndReveal: createSetWorktreesPinnedAndReveal(set, get),
  observeTerminalGitHubPullRequestLink: createObserveTerminalGitHubPullRequestLink(get),
  bumpWorktreeActivity: createBumpWorktreeActivity(set, get),
  markWorktreeVisited: createMarkWorktreeVisited(set, get),
  pruneLastVisitedTimestamps: createPruneLastVisitedTimestamps(set, get),
  seedActiveWorktreeLastVisitedIfMissing: createSeedActiveWorktreeLastVisitedIfMissing(set, get),
  setRenamingWorktreeId: createSetRenamingWorktreeId(set, get),
  remountTerminalTabForRecovery: createRemountTerminalTabForRecovery(set, get),
  settleTerminalTabRecovery: createSettleTerminalTabRecovery(set, get),
  setActiveWorktree: createSetActiveWorktree(set, get),
  setActiveFolderWorkspace: createSetActiveFolderWorkspace(set, get),
  allWorktrees: createAllWorktrees(set, get),
  getKnownWorktreeById: createGetKnownWorktreeById(set, get),
  purgeWorktreeTerminalState: createPurgeWorktreeTerminalState(set, get),
  purgeStaleRuntimeHostState: createPurgeStaleRuntimeHostState(set, get),
  migrateWorktreeIdentity: createMigrateWorktreeIdentity(set, get)
})

/** Already-async actions whose code loads on first call, off the renderer boot graph. */
function createLazyWorktreeActions(
  ...[set, get, api]: Parameters<StateCreator<AppState, [], [], WorktreeSlice>>
): Pick<WorktreeSlice, 'createWorktree' | 'removeWorktree' | 'forceDeletePreservedBranch'> {
  const deferred = createLazyActionGroup(() =>
    import('./worktree-deferred-actions').then(({ createDeferredWorktreeActions }) =>
      createDeferredWorktreeActions(set, get, () =>
        runtimeStatusSubscriptionsFor(api).readStatuses()
      )
    )
  )
  const createWorktree = deferred((actions) => actions.createWorktree)
  return {
    // Snapshot at call time: the parent falls back to the active workspace, which can change while the chunk loads.
    createWorktree: (...args) => createWorktree(get(), ...args),
    removeWorktree: createRemoveWorktree(
      set,
      get,
      deferred((actions) => actions.completeWorktreeRemoval)
    ),
    forceDeletePreservedBranch: deferred((actions) => actions.forceDeletePreservedBranch)
  }
}
