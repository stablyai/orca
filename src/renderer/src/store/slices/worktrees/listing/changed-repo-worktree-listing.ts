import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '../../../types'
import { mapReposForWorktreeRefresh } from './worktree-refresh-pool'

/** Counts projects on this computer and SSH; paired hosts scan via their own refresh. */
export function countNonRuntimeRepos(repos: readonly Repo[]): number {
  let count = 0
  for (const repo of repos) {
    if (parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime') {
      count += 1
    }
  }
  return count
}

/** Runtime repos list through their host's catalog refresh. */
export function refreshChangedNonRuntimeRepoWorktrees(
  state: Pick<AppState, 'repos' | 'fetchWorktrees'>,
  knownRepos: readonly Repo[]
): void {
  const knownKinds = new Map(
    knownRepos.map((repo) => [getRepoHostIdentity(repo), getRepoKind(repo)])
  )
  const changed = state.repos.filter(
    (repo) =>
      knownKinds.get(getRepoHostIdentity(repo)) !== getRepoKind(repo) &&
      parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime'
  )
  void mapReposForWorktreeRefresh(changed, (repo) =>
    state.fetchWorktrees(repo.id, { executionHostId: getRepoExecutionHostId(repo) })
  )
}
