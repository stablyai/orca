import type { Repo } from '../../../shared/repository/repo-types'

/** "Use global" removes the project's own value, so it follows the host's setting again. */
export function clearInheritedWorktreePlacement(
  repo: Repo,
  updates: { worktreeBasePath?: string; nestWorkspaces?: boolean | null }
): void {
  if ('worktreeBasePath' in updates && updates.worktreeBasePath === undefined) {
    delete repo.worktreeBasePath
    delete updates.worktreeBasePath
  }
  if ('nestWorkspaces' in updates && updates.nestWorkspaces == null) {
    delete repo.nestWorkspaces
    delete updates.nestWorkspaces
  }
}
