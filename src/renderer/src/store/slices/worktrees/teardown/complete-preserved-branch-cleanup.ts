import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet } from '../listing/worktree-slice-types'
import { showPreservedBranchToast } from '@/components/sidebar/workspace-actions/deletion/preserved-branch-toast'

export async function completePreservedBranchCleanup({
  get,
  worktreeId,
  removalResult,
  worktreeBeforeRemoval,
  branchCleanupOptions,
  suppressToast,
  canDelete
}: {
  get: WorktreeSliceGet
  worktreeId: string
  removalResult: RemoveWorktreeResult | undefined
  worktreeBeforeRemoval: Pick<Worktree, 'displayName' | 'isMainWorktree'> | undefined
  branchCleanupOptions: NonNullable<Parameters<WorktreeSlice['forceDeletePreservedBranch']>[3]>
  suppressToast: boolean
  canDelete?: () => boolean
}): Promise<boolean> {
  const preservedBranch = removalResult?.preservedBranch
  if (!preservedBranch) {
    return false
  }
  // A detached checkout's commits live only on the branch Orca just made, so the always-delete
  // preference never applies to it.
  const honorsAlwaysDelete = preservedBranch.reason !== 'detached-commits'
  const autoDeleted =
    preservedBranch.head &&
    honorsAlwaysDelete &&
    get().settings?.alwaysForceDeletePreservedBranches === true
      ? (
          await get().forceDeletePreservedBranch(
            worktreeId,
            preservedBranch.branchName,
            preservedBranch.head,
            { ...branchCleanupOptions, suppressToast: true }
          )
        ).ok
      : false
  if (!autoDeleted && !suppressToast) {
    showPreservedBranchToast(
      canDelete?.() === false
        ? { ...removalResult, preservedBranch: { ...preservedBranch, head: undefined } }
        : removalResult,
      worktreeBeforeRemoval,
      (branch, expectedHead) => {
        void get().forceDeletePreservedBranch(
          worktreeId,
          branch,
          expectedHead,
          branchCleanupOptions
        )
      },
      honorsAlwaysDelete
        ? () => get().updateSettingsOrThrow({ alwaysForceDeletePreservedBranches: true })
        : undefined
    )
  }
  return autoDeleted
}
