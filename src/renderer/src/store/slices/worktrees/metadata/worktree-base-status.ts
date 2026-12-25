import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppStoreGet, AppStoreSet } from '../../../types'
export function createUpdateWorktreeBaseStatus(
  set: AppStoreSet,
  _get: AppStoreGet
): WorktreeSlice['updateWorktreeBaseStatus'] {
  return (event) => {
    set((s) => ({
      baseStatusByWorktreeId: {
        ...s.baseStatusByWorktreeId,
        [event.worktreeId]: event
      }
    }))
  }
}

export function createUpdateWorktreeRemoteBranchConflict(
  set: AppStoreSet,
  _get: AppStoreGet
): WorktreeSlice['updateWorktreeRemoteBranchConflict'] {
  return (event) => {
    set((s) => ({
      remoteBranchConflictByWorktreeId: {
        ...s.remoteBranchConflictByWorktreeId,
        [event.worktreeId]: event
      }
    }))
  }
}
