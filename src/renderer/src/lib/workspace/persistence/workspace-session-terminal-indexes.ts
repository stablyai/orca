import { getRepoSshConnectionId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

const hasSshRepoCache = new WeakMap<readonly Repo[], boolean>()
const lastWorktreeRepoIdCache = new WeakMap<
  Readonly<Record<string, readonly Worktree[]>>,
  Map<string, string>
>()

export function hasAnySshRepo(repos: readonly Repo[]): boolean {
  let hasSshRepo = hasSshRepoCache.get(repos)
  if (hasSshRepo === undefined) {
    hasSshRepo = repos.some((repo) => Boolean(getRepoSshConnectionId(repo)))
    hasSshRepoCache.set(repos, hasSshRepo)
  }
  return hasSshRepo
}

/** Preserve last-wins duplicate worktree id semantics across repos without flattening on every save. */
export function getIndexedLastWorktreeRepoId(
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
): ReadonlyMap<string, string> {
  let byId = lastWorktreeRepoIdCache.get(worktreesByRepo)
  if (!byId) {
    byId = new Map()
    for (const worktrees of Object.values(worktreesByRepo)) {
      for (const worktree of worktrees) {
        byId.set(worktree.id, worktree.repoId)
      }
    }
    lastWorktreeRepoIdCache.set(worktreesByRepo, byId)
  }
  return byId
}
