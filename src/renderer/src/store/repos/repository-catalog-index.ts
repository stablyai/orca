import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { AppState } from '../types'

const repoMapCache = new WeakMap<
  AppState['repos'],
  { byId: Map<string, Repo>; rowsById: Map<string, Repo[]> }
>()
const rowsByIdOfMap = new WeakMap<ReadonlyMap<string, Repo>, Map<string, Repo[]>>()

function getRepoSnapshot(repos: AppState['repos']) {
  const cached = repoMapCache.get(repos)
  if (cached) {
    return cached
  }
  const byId = new Map<string, Repo>()
  const rowsById = new Map<string, Repo[]>()
  for (const repo of repos) {
    const id = repo.id
    byId.set(id, repo)
    const rows = rowsById.get(id)
    if (rows) {
      rows.push(repo)
    } else {
      rowsById.set(id, [repo])
    }
  }
  const snapshot = { byId, rowsById }
  repoMapCache.set(repos, snapshot)
  rowsByIdOfMap.set(byId, rowsById)
  return snapshot
}

export function getIndexedRepoMap(repos: AppState['repos']): Map<string, Repo> {
  return getRepoSnapshot(repos).byId
}

/** Preserve every physical row so callers can reject same-host duplicates too. */
export function getIndexedReposById(repos: AppState['repos'], repoId: string): readonly Repo[] {
  return getRepoSnapshot(repos).rowsById.get(repoId) ?? []
}

/** Every row behind a map from getIndexedRepoMap (which keeps one per id), so a same-id pair stays whole. */
export function getRepoRowsBehindMap(
  map: ReadonlyMap<string, Repo>,
  repoId: string
): readonly Repo[] {
  const rows = rowsByIdOfMap.get(map)?.get(repoId)
  if (rows) {
    return rows
  }
  const repo = map.get(repoId)
  return repo ? [repo] : []
}

export function getIndexedWorktreeRepo(
  map: ReadonlyMap<string, Repo>,
  worktree: Pick<Worktree, 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>
): Repo | undefined {
  const rows = getRepoRowsBehindMap(map, worktree.repoId)
  if (rows.length <= 1) {
    return rows[0]
  }
  // Why: a paired HUB projects its repos under the runtime host, also for a worktree that runs on SSH.
  const hostId = worktree.runtimeOwnerEnvironmentId
    ? toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
    : (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)
  return rows.find((repo) => getRepoExecutionHostId(repo) === hostId)
}
