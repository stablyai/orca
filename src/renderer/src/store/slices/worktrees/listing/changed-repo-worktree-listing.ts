import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AppState } from '../../../types'
import { selectDetectedWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { worktreeMatchesHost } from './worktree-host-ownership'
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

/** Scans paired projects newly entering a host's live list that have no prior listing on that host. */
export function scanUnlistedNewRuntimeRepos(
  get: () => Pick<AppState, 'fetchWorktrees' | 'fetchWorktreeLineage'>,
  hostId: ExecutionHostId,
  previousState: Pick<AppState, 'repos' | 'detectedWorktreesByRepo'>,
  nextHostRepos: readonly Repo[],
  hadLiveCatalog: boolean
): void {
  if (parseExecutionHostId(hostId)?.kind !== 'runtime') {
    return
  }
  const priorIds = hadLiveCatalog
    ? new Set(
        previousState.repos.filter((r) => getRepoExecutionHostId(r) === hostId).map((r) => r.id)
      )
    : null
  const detectedByRepo = selectDetectedWorktreesByRepo(previousState)
  const unlisted = nextHostRepos.filter((repo) => {
    if (priorIds?.has(repo.id)) {
      return false
    }
    const detected = detectedByRepo[repo.id]
    return (
      !detected ||
      (previousState.repos.some((r) => r.id === repo.id && getRepoExecutionHostId(r) !== hostId) &&
        !detected.worktrees.some((w) => worktreeMatchesHost(w, hostId)))
    )
  })
  if (unlisted.length === 0) {
    return
  }
  void mapReposForWorktreeRefresh(unlisted, (repo) =>
    get().fetchWorktrees(repo.id, { executionHostId: hostId, suppressRemoteLineageRefresh: true })
  ).then((results) => {
    if (results.some(Boolean)) {
      void get()
        .fetchWorktreeLineage({ executionHostId: hostId })
        .catch(() => {})
    }
  })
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
