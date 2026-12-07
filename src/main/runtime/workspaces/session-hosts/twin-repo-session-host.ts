import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '../../../../shared/workspace-session/workspace-session-contested-primary-host'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type CachedWorktreeHost = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

type TwinRepoStore = Pick<RuntimeStore, 'getWorkspaceSession' | 'getWorkspaceSessionHostIds'>

const WORKTREE_KEYED_FIELDS = new Set(
  Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP)
    .filter(
      (entry): entry is [keyof WorkspaceSessionState, 'worktreeKeyed'] =>
        entry[1] === 'worktreeKeyed'
    )
    .map(([field]) => field)
)

export function partitionHoldsWorktree(
  session: WorkspaceSessionState | undefined,
  worktreeId: string
): boolean {
  const workspaceKey = worktreeWorkspaceKey(worktreeId)
  for (const field of WORKTREE_KEYED_FIELDS) {
    const record: unknown = session?.[field]
    if (
      typeof record === 'object' &&
      record !== null &&
      (Object.hasOwn(record, worktreeId) || Object.hasOwn(record, workspaceKey))
    ) {
      return true
    }
  }
  return false
}

function cachedWorktreeHostId(worktree: CachedWorktreeHost): ExecutionHostId | null {
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  return runtimeOwner
    ? toRuntimeExecutionHostId(runtimeOwner)
    : (parseExecutionHostId(worktree.hostId)?.id ?? null)
}

/** Match window save routing for same-id repos: prefer holding partitions unless listing contradicts them, use shared primary for duplicates, then runtime owner or local fallback. */
export function resolveTwinRepoSessionHostId(
  store: TwinRepoStore,
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[],
  repoId: string,
  worktreeId: string,
  cachedWorktrees: readonly CachedWorktreeHost[] | null
): ExecutionHostId | null {
  const twins = contestedPartitionHosts(
    repos.filter((repo) => repo.id === repoId).map((repo) => getRepoExecutionHostId(repo))
  )
  if (twins.length < 2) {
    return null
  }
  const listed = contestedPartitionHosts(
    (cachedWorktrees ?? [])
      .filter((worktree) => worktree.id === worktreeId)
      .map(cachedWorktreeHostId)
      .filter((hostId): hostId is ExecutionHostId => hostId !== null)
  )
  const saved = [
    ...new Set<ExecutionHostId>([
      LOCAL_EXECUTION_HOST_ID,
      ...(store.getWorkspaceSessionHostIds?.() ?? [])
    ])
  ].filter((hostId) => partitionHoldsWorktree(store.getWorkspaceSession?.(hostId), worktreeId))
  if (saved.length > 0) {
    const savedPrimary = pickPrimaryHostForClaims(saved)
    if (listed.length === 0 || listed.includes(savedPrimary)) {
      return savedPrimary
    }
  }
  if (listed.length > 1) {
    return pickPrimaryHostForClaims(listed)
  }
  const runtimeOwners = listed.filter((hostId) => parseExecutionHostId(hostId)?.kind === 'runtime')
  return runtimeOwners.length === 1 ? runtimeOwners[0]! : LOCAL_EXECUTION_HOST_ID
}

const NO_TWIN_LISTINGS_ROUTE_TOKEN = 'no-twin-listings'
const twinListingTokenCache = new WeakMap<
  readonly CachedWorktreeHost[],
  { twinKey: string; token: string }
>()

/** Stable token that moves only when twin-repo worktrees' listed hosts change; non-twin listings cannot re-home any workspace. */
export function twinRepoRouteListingToken(
  store: {
    getRepos?: () => readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  } | null,
  cachedWorktrees: readonly CachedWorktreeHost[] | null | undefined
): unknown {
  if (!cachedWorktrees || cachedWorktrees.length === 0) {
    return NO_TWIN_LISTINGS_ROUTE_TOKEN
  }
  const repos = store?.getRepos?.()
  if (!repos) {
    return cachedWorktrees
  }
  if (repos.length < 2) {
    return NO_TWIN_LISTINGS_ROUTE_TOKEN
  }
  const seen = new Set<string>()
  const twins = new Set<string>()
  for (const repo of repos) {
    if (seen.has(repo.id)) {
      twins.add(repo.id)
    } else {
      seen.add(repo.id)
    }
  }
  if (twins.size === 0) {
    return NO_TWIN_LISTINGS_ROUTE_TOKEN
  }
  const twinKey = [...twins].sort().join('\u0000')
  const cached = twinListingTokenCache.get(cachedWorktrees)
  if (cached && cached.twinKey === twinKey) {
    return cached.token
  }
  const hostsByWorktreeId = new Map<string, Set<ExecutionHostId>>()
  for (const worktree of cachedWorktrees) {
    if (!twins.has(getRepoIdFromWorktreeId(worktree.id))) {
      continue
    }
    const hostId = cachedWorktreeHostId(worktree)
    if (!hostId) {
      continue
    }
    let hosts = hostsByWorktreeId.get(worktree.id)
    if (!hosts) {
      hosts = new Set()
      hostsByWorktreeId.set(worktree.id, hosts)
    }
    hosts.add(hostId)
  }
  const token =
    hostsByWorktreeId.size === 0
      ? NO_TWIN_LISTINGS_ROUTE_TOKEN
      : `twins:${[...hostsByWorktreeId.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, hosts]) => `${id}=${[...hosts].sort().join(',')}`)
          .join('\u0001')}`
  twinListingTokenCache.set(cachedWorktrees, { twinKey, token })
  return token
}
