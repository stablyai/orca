import { getRepoSshConnectionId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

type RepoIndexEntry = {
  byId: Map<string, Repo>
  hasSshRepo: boolean
}

const repoIndexCache = new WeakMap<readonly Repo[], RepoIndexEntry>()
const lastWorktreeRepoIdCache = new WeakMap<
  Readonly<Record<string, readonly Worktree[]>>,
  Map<string, string>
>()

function getRepoIndex(repos: readonly Repo[]): RepoIndexEntry {
  let entry = repoIndexCache.get(repos)
  if (!entry) {
    const byId = new Map<string, Repo>()
    let hasSshRepo = false
    for (const repo of repos) {
      byId.set(repo.id, repo)
      if (!hasSshRepo && getRepoSshConnectionId(repo)) {
        hasSshRepo = true
      }
    }
    entry = { byId, hasSshRepo }
    repoIndexCache.set(repos, entry)
  }
  return entry
}

export function getIndexedRepoById(repos: readonly Repo[]): ReadonlyMap<string, Repo> {
  return getRepoIndex(repos).byId
}

export function hasAnySshRepo(repos: readonly Repo[]): boolean {
  return getRepoIndex(repos).hasSshRepo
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
