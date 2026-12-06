import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { LocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { canUnregisterMissingCheckout } from '../../workspaces/removal/local-worktree-removal-recovery'
import { isAlreadyRemovedWorktreePath } from '../worktrees/removal/worktree-removal-filesystem'
import {
  resolveWorkspaceCleanupWorktreeGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

/** Git's prunable flag can come from a cached listing; a fresh stat keeps a restored checkout's Git protections. */
export async function isWorkspaceCleanupCheckoutMissing(
  worktree: Pick<
    Worktree,
    'path' | 'branch' | 'prunable' | 'isMainWorktree' | 'hostId' | 'taskFolderMembers'
  >,
  {
    repo,
    route,
    localGitOptions,
    signal,
    onFilesystemStalled
  }: {
    repo: Repo
    route: WorkspaceCleanupGitRoute
    localGitOptions: LocalProjectWorktreeGitOptions
    signal?: AbortSignal
    onFilesystemStalled: () => void
  }
): Promise<boolean> {
  // Git never marks a locked registration prunable, so locked rows keep their Git-status blocker.
  // Rows Orca refuses to unregister keep their Git-status blocker too. Unregistering a task-folder
  // anchor keeps its companion checkouts but drops Orca's only record of them.
  if (worktree.prunable !== true || (worktree.taskFolderMembers?.length ?? 0) > 0) {
    return false
  }
  if (
    resolveWorkspaceCleanupWorktreeGitRoute(route, worktree, repo).kind !== 'local' ||
    !canUnregisterMissingCheckout(worktree, localGitOptions)
  ) {
    return false
  }
  try {
    return await withWorkspaceCleanupTimeout(
      () => isAlreadyRemovedWorktreePath(worktree.path, localGitOptions),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking whether the checkout exists.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    // The stat cannot be cancelled, so a hung mount must stop the scan queueing more of them.
    onFilesystemStalled()
    return false
  }
}
