import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { showPreservedBranchToast } from '@/components/sidebar/workspace-actions/deletion/preserved-branches/preserved-branch-toast'
import type { AppStoreGet } from '../../../types'

export async function completePreservedBranchCleanup({
  get,
  worktreeId,
  removalResult,
  worktreeBeforeRemoval,
  branchCleanupOptions,
  suppressToast,
  canDelete
}: {
  get: AppStoreGet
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
  // Detached commits need confirmation. An incomplete default check needs a manual retry.
  const honorsAlwaysDelete = preservedBranch.reason === undefined
  const automatic =
    preservedBranch.head &&
    honorsAlwaysDelete &&
    get().settings?.alwaysForceDeletePreservedBranches === true
      ? await get().forceDeletePreservedBranch(
          worktreeId,
          preservedBranch.branchName,
          preservedBranch.head,
          { ...branchCleanupOptions, suppressToast: true }
        )
      : undefined
  if (automatic?.ok || automatic?.recoveryReported) {
    return true
  }
  if (!suppressToast) {
    showPreservedBranchToast(
      canDelete?.() === false
        ? { ...removalResult, preservedBranch: { ...preservedBranch, head: undefined } }
        : removalResult,
      worktreeBeforeRemoval,
      async (branch, expectedHead) => {
        const result = await get().forceDeletePreservedBranch(
          worktreeId,
          branch,
          expectedHead,
          branchCleanupOptions
        )
        return !result.ok && result.refusalCode === 'default_branch_unverified' ? 'keep' : 'dismiss'
      },
      honorsAlwaysDelete
        ? () => get().updateSettingsOrThrow({ alwaysForceDeletePreservedBranches: true })
        : undefined
    )
  }
  return false
}
