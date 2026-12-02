import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '../../../types'
import { mapReposForWorktreeRefresh } from './worktree-refresh-pool'

/** Lists local and SSH repos missing from `knownRepos`; runtime repos list through their host's catalog refresh. */
export function listNonRuntimeReposAddedSince(
  state: Pick<AppState, 'repos' | 'fetchWorktrees'>,
  knownRepos: readonly Repo[]
): void {
  const knownKeys = new Set(knownRepos.map(getRepoHostIdentity))
  const added = state.repos.filter(
    (repo) =>
      !knownKeys.has(getRepoHostIdentity(repo)) &&
      parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime'
  )
  void mapReposForWorktreeRefresh(added, (repo) =>
    state.fetchWorktrees(repo.id, { executionHostId: getRepoExecutionHostId(repo) })
  )
}
