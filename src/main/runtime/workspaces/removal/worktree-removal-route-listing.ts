import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { WorktreeRemovalRoute } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { listVisibleWorktreeGraphStrict } from '../../../git/worktrees/catalog/worktree-listing'

/** Require a validated local removal route before listing, preventing reads before non-local hosts are refused. */
export async function listWorktreesOnRemovalRoute(
  _route: WorktreeRemovalRoute,
  repo: Repo,
  store: ProjectRuntimeResolutionStore
): Promise<{
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions
  registeredWorktrees: GitWorktreeInfo[]
}> {
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  return {
    localWorktreeGitOptions,
    registeredWorktrees: Object.keys(localWorktreeGitOptions).length
      ? await listVisibleWorktreeGraphStrict(repo.path, localWorktreeGitOptions)
      : await listVisibleWorktreeGraphStrict(repo.path)
  }
}
