import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { deleteBranchOfUnregisteredWorktree } from '../../git/worktrees/removal/worktree-removal'
import {
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions,
  type VerifiedMergedBranchHead
} from '../../git/worktrees/worktree-operation-options'
import { runWorktreeChangeInvalidators } from '../../ipc/worktrees/listing/worktree-change-invalidators'

/** Finishes a delete whose checkout and Git row are already gone, e.g. removed by the archive hook. */
export async function finishAlreadyRemovedLocalWorktree(args: {
  repoId: string
  repoPath: string
  worktree: Pick<GitWorktreeInfo, 'path' | 'branch' | 'head'>
  deleteBranch: boolean
  verifiedMergedBranch?: VerifiedMergedBranchHead
  localOptions: GitWorktreeExecOptions
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  teardown: () => Promise<void>
}): Promise<RemoveWorktreeResult> {
  const { path, branch, head } = args.worktree
  const gate = await args.acquireWatcherRemoval(path)
  let removed = false
  try {
    await args.teardown()
    // Same merge-proof policy as a normal delete: merged branches go, unmerged ones are preserved.
    const branchName = normalizeLocalBranchRef(branch)
    const result = await deleteBranchOfUnregisteredWorktree(
      args.repoPath,
      path,
      branchName ? { name: branchName, head } : null,
      {
        ...args.localOptions,
        deleteBranch: args.deleteBranch,
        ...(args.verifiedMergedBranch ? { verifiedMergedBranch: args.verifiedMergedBranch } : {})
      }
    )
    removed = true
    runWorktreeChangeInvalidators(args.repoId)
    return result
  } finally {
    await gate.finish(removed)
  }
}
