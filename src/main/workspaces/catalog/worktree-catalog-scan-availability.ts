import { isUnavailablePathError } from '../../filesystem/path-availability-watch'
import { isNotGitRepositoryError } from '../../git/worktrees/worktree-operation-options'

// An unmounted volume can expose an empty mount directory without Git metadata.
export function isUnavailableWorktreeCatalogRoot(error: unknown): boolean {
  return isUnavailablePathError(error) || isNotGitRepositoryError(error)
}
