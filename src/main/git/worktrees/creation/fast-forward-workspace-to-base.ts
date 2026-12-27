import { fastForwardCheckedOutLocalBaseBranch } from '../../../../shared/worktree/base-refs/local-base-branch-fast-forward'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { localBaseBranchGit } from './worktree-base-refresh'

/** Moves a clean workspace with no commits of its own to the fetched base; anything else is left as it is. */
export async function fastForwardWorkspaceToBase(
  worktreePath: string,
  remoteTrackingRef: string,
  options: GitWorktreeExecOptions = {}
): Promise<'updated' | 'not_moved'> {
  const git = localBaseBranchGit(options)
  const containsBase = async (): Promise<boolean> => {
    try {
      await git.exec(['merge-base', '--is-ancestor', remoteTrackingRef, 'HEAD'], worktreePath)
      return true
    } catch {
      return false
    }
  }
  return runWithGitReadCacheInvalidation(async () => {
    if (await containsBase()) {
      return 'updated'
    }
    const fullRef = await git.exec(['symbolic-ref', '-q', 'HEAD'], worktreePath).then(
      ({ stdout }) => stdout.trim(),
      () => ''
    )
    if (!fullRef.startsWith('refs/heads/')) {
      return 'not_moved'
    }
    await fastForwardCheckedOutLocalBaseBranch(git, {
      repoPath: worktreePath,
      fullRef,
      remoteTrackingRef
    })
    return (await containsBase()) ? 'updated' : 'not_moved'
  })
}
