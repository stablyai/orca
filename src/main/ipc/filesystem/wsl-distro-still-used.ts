import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { getLocalGitOptionsForRepo } from '../worktrees/local-worktree-runtime-options'

/**
 * Whether a local project or folder workspace still lives in `distro`, or a project runs its Git there. Once none does, a
 * re-ask waiting for that distro to run has nothing left to refresh.
 */
export function isWslDistroStillUsedByProjects(store: RuntimeStore, distro: string): boolean {
  if (typeof store.getRepos !== 'function') {
    return true
  }
  const key = distro.trim().toLowerCase()
  const matches = (candidate: string | null | undefined): boolean =>
    candidate?.trim().toLowerCase() === key
  const usedByRepo = store
    .getRepos()
    .some(
      (repo) =>
        !getRepoRoutingConnectionId(repo) &&
        (matches(parseWslUncPath(repo.path)?.distro) ||
          matches(getLocalGitOptionsForRepo(store, repo).wslDistro))
    )
  // A folder workspace (no repo) under \\wsl.localhost\<distro> is just as much a reader.
  return (
    usedByRepo ||
    (store.getFolderWorkspaces?.() ?? []).some(
      (folder) => !folder.connectionId && matches(parseWslUncPath(folder.folderPath)?.distro)
    )
  )
}
