import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitExecOptions } from '../../git/worktrees/worktree-operation-options'
import { isAlreadyRemovedWorktreePath } from '../../ipc/worktrees/removal/worktree-removal-filesystem'
import type { LocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { preparationOwnerExitedHere } from '../creation/preparation/worktree-create-preparation-stale-cleanup'
import type { WorktreeRemovalHomeAuthority } from './worktree-removal-home-guard'
import { findRegisteredDeletableWorktree } from './worktree-removal-safety'

// `git worktree add` holds this lock only while it runs, and creates the checkout right after taking it.
export const GIT_WORKTREE_ADD_LOCK_REASON = 'initializing'

/** Like findRegisteredDeletableWorktree, but first runs `git worktree unlock` on a died add whose checkout is gone: Git never marks a locked row prunable (#17654). */
export async function findRegisteredWorktreeReleasingDiedAddLock(
  repoPath: string,
  worktreePath: string,
  worktrees: readonly GitWorktreeInfo[],
  home: WorktreeRemovalHomeAuthority,
  options: LocalProjectWorktreeGitOptions
): Promise<GitWorktreeInfo | null> {
  const worktree = findRegisteredDeletableWorktree(repoPath, worktreePath, worktrees, home)
  const isDiedAddLock =
    worktree?.lockReason === GIT_WORKTREE_ADD_LOCK_REASON ||
    (worktree?.lockReason !== undefined &&
      preparationOwnerExitedHere(worktree.lockReason, repoPath, options))
  if (
    !worktree?.locked ||
    !isDiedAddLock ||
    !(await isAlreadyRemovedWorktreePath(worktree.path, options))
  ) {
    return worktree
  }
  await gitExecFileAsync(
    ['worktree', 'unlock', '--', worktree.path],
    gitExecOptions(repoPath, options)
  )
  const { locked: _locked, lockReason: _lockReason, ...unlocked } = worktree
  return unlocked
}
