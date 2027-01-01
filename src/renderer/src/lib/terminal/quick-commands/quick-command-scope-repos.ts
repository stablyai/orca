import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

/** Projects a command saved on `hostId` can be scoped to, one per repo id. */
export function getQuickCommandScopeRepos(repos: readonly Repo[], hostId: ExecutionHostId): Repo[] {
  // Why: local commands keep paired-server repos, since they run in that server's workspaces too.
  const candidates = hostId.startsWith('runtime:')
    ? repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
    : repos
  const byId = new Map<string, Repo>()
  for (const repo of candidates) {
    // Why: scope stores only the repo id, so same-id rows are one choice; show this computer's.
    if (!byId.has(repo.id) || getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      byId.set(repo.id, repo)
    }
  }
  return [...byId.values()]
}
