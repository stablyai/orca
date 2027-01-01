import type { Repo } from '#shared/repository/repo-types'
import type { AppState } from '../types'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getIndexedRepoMap as getCachedRepoMap } from './repository-catalog-index'

export type ActiveWorkspaceRepoState = Pick<
  AppState,
  'repos' | 'activeRepoId' | 'activeWorkspaceExecutionHostId'
>

// Cache host-filtered repo branch by repos/active host; unrelated writes must not rescan every repo.
const activeWorkspaceRepoCache = new WeakMap<AppState['repos'], Map<string, Repo | null>>()

function resolveRepoOnActiveWorkspaceHost(
  state: ActiveWorkspaceRepoState,
  repoId: string,
  activeWorkspaceExecutionHostId: ExecutionHostId
): Repo | null {
  const repoCandidates = state.repos.filter((candidate) => candidate.id === repoId)
  const hostMatch = repoCandidates.find(
    (candidate) => getRepoExecutionHostId(candidate) === activeWorkspaceExecutionHostId
  )
  if (hostMatch) {
    return hostMatch
  }
  // Paired-hub repo/SSH-worktree mismatch is valid via withRepoHostOwnership; reject other mismatches.
  if (parseExecutionHostId(activeWorkspaceExecutionHostId)?.kind !== 'ssh') {
    return null
  }
  const pairedHubRepos = repoCandidates.filter(
    (candidate) => parseExecutionHostId(getRepoExecutionHostId(candidate))?.kind === 'runtime'
  )
  return pairedHubRepos.length === 1 ? pairedHubRepos[0] : null
}

export function selectRepoByIdForActiveWorkspace(
  state: ActiveWorkspaceRepoState,
  repoId: string | null,
  hostId?: ExecutionHostId
): Repo | null {
  if (!repoId) {
    return null
  }
  const targetHostId =
    hostId ?? (repoId === state.activeRepoId ? state.activeWorkspaceExecutionHostId : null)
  if (!targetHostId) {
    return getCachedRepoMap(state.repos).get(repoId) ?? null
  }
  // Key cache entries by (hostId, repoId) so distinct hosts with the same repo id never collide.
  let byHost = activeWorkspaceRepoCache.get(state.repos)
  if (!byHost) {
    byHost = new Map()
    activeWorkspaceRepoCache.set(state.repos, byHost)
  }
  const cacheKey = `${targetHostId}\u0000${repoId}`
  const cached = byHost.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const resolved = resolveRepoOnActiveWorkspaceHost(state, repoId, targetHostId)
  byHost.set(cacheKey, resolved)
  return resolved
}
