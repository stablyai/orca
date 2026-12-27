import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  deleteBranchOfUnregisteredWorktree,
  localBranchExists
} from '../../git/worktrees/removal/worktree-removal'
import {
  gitExecOptions,
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions
} from '../../git/worktrees/worktree-operation-options'

/**
 * Deletes the branch Orca created with a workspace once work moved to another branch. The checked-out
 * branch has its own cleanup; this one keeps the same proof that no commit is lost.
 */
export async function removeUnusedCreatedBranch(args: {
  repoPath: string
  worktree: { path: string; branch: string }
  createdBranch: WorktreeMeta['createdBranch']
  deleteBranch: boolean
  gitOptions: GitWorktreeExecOptions
}): Promise<void> {
  const { repoPath, worktree, createdBranch, gitOptions } = args
  if (
    !args.deleteBranch ||
    !createdBranch ||
    createdBranch === normalizeLocalBranchRef(worktree.branch)
  ) {
    return
  }
  try {
    if (
      !(await localBranchExists(repoPath, createdBranch, gitOptions)) ||
      (await hasRemoteCopy(repoPath, createdBranch, gitOptions))
    ) {
      return
    }
    await deleteBranchOfUnregisteredWorktree(
      repoPath,
      worktree.path,
      { name: createdBranch, head: '' },
      gitOptions
    )
  } catch (error) {
    console.warn(`[worktrees] Failed to clean up unused branch "${createdBranch}"`, error)
  }
}

/** Remote names may contain slashes, so any depth counts as a copy. */
async function hasRemoteCopy(
  repoPath: string,
  branchName: string,
  gitOptions: GitWorktreeExecOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    ['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/**/${branchName}`],
    gitExecOptions(repoPath, gitOptions)
  )
  return stdout.trim().length > 0
}
