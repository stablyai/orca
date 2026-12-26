import type { Worktree } from '../../../shared/worktree/types'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { isReleasableDiedAddLock } from '../../workspaces/removal/died-worktree-add-lock'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'
import type { DiscoveredLocalCleanupRepo } from './workspace-cleanup-worktree-listing'

/** Whether removal would refuse this row's Git lock; a check that cannot finish keeps the lock. */
export async function isWorkspaceCleanupLockedByGit(
  worktree: Pick<Worktree, 'locked' | 'lockReason' | 'path'>,
  { repo, localGitOptions = {} }: Pick<DiscoveredLocalCleanupRepo, 'repo' | 'localGitOptions'>,
  signal?: AbortSignal
): Promise<boolean> {
  if (!worktree.locked) {
    return false
  }
  if (await blockedWslDistroForPath(worktree.path)) {
    return true
  }
  try {
    return !(await withWorkspaceCleanupTimeout(
      () => isReleasableDiedAddLock(worktree, repo.path, localGitOptions),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking the worktree lock.',
      signal
    ))
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return true
  }
}
