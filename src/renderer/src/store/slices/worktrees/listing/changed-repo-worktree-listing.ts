import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '../../../types'
import { mapReposForWorktreeRefresh } from './worktree-refresh-pool'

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
