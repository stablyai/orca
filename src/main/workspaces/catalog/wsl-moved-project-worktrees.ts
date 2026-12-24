import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { listStoredWorktreeRowsForRepo } from '../../runtime/workspaces/catalog/repo-worktree-row-resolution'

type SavedWorktreeStore = Pick<RuntimeStore, 'getRepos'> &
  Partial<Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'>>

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
