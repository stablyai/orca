import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { pickerRepos, projectsHiddenHostsRevision } from '#shared/project/catalog/hidden-projects'
import type { Repo } from '#shared/repository/repo-types'

type Repos = Repo[]

let last: { repos: Repos; chosen: string; revision: number; list: Repos } | null = null

/** The picker's list without hidden projects, identical across renders while its inputs are. */
export function composerPickerRepos(repos: Repos, chosen: string): Repos {
  const revision = projectsHiddenHostsRevision()
  if (last?.repos !== repos || last.chosen !== chosen || last.revision !== revision) {
    last = { repos, chosen, revision, list: pickerRepos(repos, chosen) }
  }
  return last.list
}

export function isRepoIdOnSeveralHosts(repos: readonly Repo[], repoId: string): boolean {
  const copies = repos.filter((repo) => repo.id === repoId)
  return new Set(copies.map((repo) => getRepoExecutionHostId(repo))).size > 1
}

/** A shared repo id in a group resolves among the group's own host only. */
export function getSharedIdGroupHostId(
  group: Parameters<typeof getRepoExecutionHostId>[0] | null,
  repos: readonly Repo[],
  repoId: string
): ExecutionHostId | null {
  return group && isRepoIdOnSeveralHosts(repos, repoId) ? getRepoExecutionHostId(group) : null
}
