import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import { isWslMoveRepoHostOwned } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { listStoredWorktreeRowsForRepo } from '../../runtime/workspaces/catalog/repo-worktree-row-resolution'

type SavedWorktreeStore = Pick<RuntimeStore, 'getRepos'> &
  Partial<Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'>>

/** A Git project a committed move gave to its WSL host; this process must not list its worktrees. */
export function isWslMovedGitProject(repo: Repo): boolean {
  return !isFolderRepo(repo) && isWslMoveRepoHostOwned(repo)
}

export class WslMovedProjectCatalogError extends WorktreeCatalogUnavailableError {
  constructor(repo: Repo) {
    super(`Worktree catalog unavailable for ${repo.path}: the project moved to its WSL host.`)
    this.name = 'WslMovedProjectCatalogError'
  }
}

/** A moved project's checkouts from saved records alone: its WSL host, not this process, runs its Git. */
export function listWslMovedProjectWorktreePaths(store: SavedWorktreeStore, repo: Repo): string[] {
  const stored = listStoredWorktreeRowsForRepo(
    {
      getRepos: () => store.getRepos(),
      getAllWorktreeMeta: () => store.getAllWorktreeMeta?.() ?? {},
      ...(store.getAllWorktreeMetaForHost
        ? {
            getAllWorktreeMetaForHost: (hostId, repoId) =>
              store.getAllWorktreeMetaForHost?.(hostId, repoId) ?? {}
          }
        : {})
    },
    repo
  )
  const paths = stored.map((row) => row.path)
  return stored.some((row) => row.isMainWorktree) ? paths : [repo.path, ...paths]
}
