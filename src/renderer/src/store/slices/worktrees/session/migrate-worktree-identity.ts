import type { WorktreeSlice } from '../worktree-slice-contract'
import { migrateHugeRepoWarningDismissal } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'
import { migrateHostedReviewLinkMutationGeneration } from '../metadata/hosted-review-link-mutation'
import { buildWorktreeRenameState } from './worktree-identity-rename-state'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createMigrateWorktreeIdentity(
  set: AppStoreSet,
  _get: AppStoreGet
): WorktreeSlice['migrateWorktreeIdentity'] {
  return (oldWorktreeId: string, newWorktreeId: string) => {
    if (oldWorktreeId === newWorktreeId) {
      return
    }
    // Why: invalidate pre-rename toast actions before publishing the new path, carrying the dismissal forward.
    migrateHugeRepoWarningDismissal(oldWorktreeId, newWorktreeId)
    set((s) => {
      const patch = buildWorktreeRenameState(s, oldWorktreeId, newWorktreeId)
      return Object.keys(patch).length > 0 ? patch : s
    })
    migrateHostedReviewLinkMutationGeneration(oldWorktreeId, newWorktreeId)
  }
}
