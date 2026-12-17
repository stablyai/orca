import type { WorktreeSliceGet, WorktreeSliceSet } from './listing/worktree-slice-types'
import type { RuntimeStatuses } from '../runtime-status/views/runtime-status-owner'
import { createCreateWorktree } from './create/create-worktree'
import { createCompleteWorktreeRemoval } from './teardown/remove-worktree-body'
import { createForceDeletePreservedBranch } from './teardown/force-delete-preserved-branch'

/** Async worktree actions loaded on first use; createWorktreeSlice wires them through createLazyActionGroup. */
export function createDeferredWorktreeActions(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet,
  readStatuses: () => RuntimeStatuses
) {
  return {
    createWorktree: createCreateWorktree(set, get, readStatuses),
    completeWorktreeRemoval: createCompleteWorktreeRemoval(set, get),
    forceDeletePreservedBranch: createForceDeletePreservedBranch(set, get)
  }
}
