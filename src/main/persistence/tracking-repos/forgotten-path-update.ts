import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  mergeExternalWorktreeInboxPaths,
  subtractExternalWorktreeInboxPaths
} from '../../../shared/worktree/visibility/external-worktree-inbox'

export function forgottenPathUpdate(
  repo: Repo,
  paths: readonly string[],
  action: 'forget' | 'release'
): Pick<Repo, 'forgottenWorktreePaths' | 'importedExternalWorktreePaths'> | undefined {
  if (isFolderRepo(repo)) {
    return undefined
  }
  const forgotten = repo.forgottenWorktreePaths
  if (action === 'release') {
    if (!forgotten?.length) {
      return undefined
    }
    const remaining = subtractExternalWorktreeInboxPaths(forgotten, paths)
    return remaining.length === forgotten.length ? undefined : { forgottenWorktreePaths: remaining }
  }
  return {
    forgottenWorktreePaths: mergeExternalWorktreeInboxPaths(forgotten, paths),
    ...(repo.importedExternalWorktreePaths
      ? {
          importedExternalWorktreePaths: subtractExternalWorktreeInboxPaths(
            repo.importedExternalWorktreePaths,
            paths
          )
        }
      : {})
  }
}
