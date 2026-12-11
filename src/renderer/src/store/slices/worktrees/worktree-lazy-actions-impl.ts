import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import { createCreateWorktree } from './create/create-worktree'
import { createPrefetchWorktreeCreateBase } from './create/prefetch-worktree-create-base'
import { createForceDeletePreservedBranch } from './teardown/force-delete-preserved-branch'
import { createRemoveWorktree } from './teardown/remove-worktree'
import type { WorktreeSlice } from './worktree-slice-contract'

type WorktreeSliceCreator = StateCreator<AppState, [], [], WorktreeSlice>
type WorktreeSet = Parameters<WorktreeSliceCreator>[0]
type WorktreeGet = Parameters<WorktreeSliceCreator>[1]
type WorktreeApi = Parameters<WorktreeSliceCreator>[2]

export type WorktreeLazyActions = Pick<
  WorktreeSlice,
  'prefetchWorktreeCreateBase' | 'createWorktree' | 'removeWorktree' | 'forceDeletePreservedBranch'
>

export function createWorktreeLazyActions(
  set: WorktreeSet,
  get: WorktreeGet,
  api: WorktreeApi
): WorktreeLazyActions {
  return {
    prefetchWorktreeCreateBase: createPrefetchWorktreeCreateBase(set, get),
    createWorktree: createCreateWorktree(set, get, () =>
      runtimeStatusSubscriptionsFor(api).readStatuses()
    ),
    removeWorktree: createRemoveWorktree(set, get),
    forceDeletePreservedBranch: createForceDeletePreservedBranch(set, get)
  }
}
