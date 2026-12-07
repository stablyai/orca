import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WORKTREE_ID_SEPARATOR } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { isLocalOnlyWorktreeMetaId } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { resolveAliasIdentityKey } from './worktree-identity-alias'

type WorktreeMetaState = Pick<
  PersistedState,
  'worktreeMeta' | 'worktreeMetaByIdentity' | 'worktreeIdentityAliases'
>

export type WorktreeHostMetaRuntime = { readonly state: WorktreeMetaState }

type AliasEntry = { alias: string; worktreeId: string }

type HostAliasBucket = {
  all: AliasEntry[]
  byRepo: Map<string, AliasEntry[]>
}

type WorktreeHostMetaIndex = {
  worktreeMeta: WorktreeMetaState['worktreeMeta']
  aliases: WorktreeMetaState['worktreeIdentityAliases']
  metaByIdentity: WorktreeMetaState['worktreeMetaByIdentity']
  totalEntries: number
  metaIdsByRepoId: Map<string, string[]>
  metaIdsByHost: Map<string, string[]>
  aliasesByHost: Map<string, HostAliasBucket>
}

const trackedRuntimes = new WeakSet<WorktreeHostMetaRuntime>()
const indexByRuntime = new WeakMap<WorktreeHostMetaRuntime, WorktreeHostMetaIndex>()
const HOST_SEPARATOR = '|'
const ORACLE_MAX_ENTRIES = 256

/** Enable indexed host/repo metadata lookups for a Store runtime whose writes invalidate via scheduleSave. */
export function trackIndexedWorktreeHostMetaRuntime(runtime: WorktreeHostMetaRuntime): void {
  trackedRuntimes.add(runtime)
}

export function invalidateWorktreeHostMetaIndex(runtime: WorktreeHostMetaRuntime): void {
  indexByRuntime.delete(runtime)
}

function matchesRepoId(worktreeId: string, repoId: string, repoPrefix: string): boolean {
  return worktreeId.startsWith(repoPrefix) || worktreeId === repoId
}

function pushBucket<T>(map: Map<string, T[]>, key: string, value: T): void {
  const bucket = map.get(key)
  if (bucket) {
    bucket.push(value)
  } else {
    map.set(key, [value])
  }
}

function indexByMatchingRepoIds<T>(map: Map<string, T[]>, worktreeId: string, value: T): void {
  pushBucket(map, worktreeId, value)
  let sep = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
  while (sep !== -1) {
    if (sep > 0) {
      pushBucket(map, worktreeId.slice(0, sep), value)
    }
    sep = worktreeId.indexOf(WORKTREE_ID_SEPARATOR, sep + 1)
  }
}

function buildWorktreeHostMetaIndex(state: WorktreeMetaState): WorktreeHostMetaIndex {
  const { worktreeMeta, worktreeIdentityAliases: aliases, worktreeMetaByIdentity } = state
  const metaIdsByRepoId = new Map<string, string[]>()
  const metaIdsByHost = new Map<string, string[]>()
  let totalEntries = 0
  for (const worktreeId in worktreeMeta) {
    if (!Object.hasOwn(worktreeMeta, worktreeId)) {
      continue
    }
    totalEntries += 1
    const meta = worktreeMeta[worktreeId]!
    indexByMatchingRepoIds(metaIdsByRepoId, worktreeId, worktreeId)
    pushBucket(metaIdsByHost, meta.hostId ?? '', worktreeId)
  }
  const aliasesByHost = new Map<string, HostAliasBucket>()
  if (aliases) {
    for (const alias in aliases) {
      if (!Object.hasOwn(aliases, alias)) {
        continue
      }
      totalEntries += 1
      const pipe = alias.indexOf(HOST_SEPARATOR)
      if (pipe <= 0 || pipe + 1 >= alias.length) {
        continue
      }
      const host = alias.slice(0, pipe)
      const worktreeId = alias.slice(pipe + 1)
      let hostBucket = aliasesByHost.get(host)
      if (!hostBucket) {
        hostBucket = { all: [], byRepo: new Map() }
        aliasesByHost.set(host, hostBucket)
      }
      const entry: AliasEntry = { alias, worktreeId }
      hostBucket.all.push(entry)
      indexByMatchingRepoIds(hostBucket.byRepo, worktreeId, entry)
    }
  }
  return {
    worktreeMeta,
    aliases,
    metaByIdentity: worktreeMetaByIdentity,
    totalEntries,
    metaIdsByRepoId,
    metaIdsByHost,
    aliasesByHost
  }
}

function getOrBuildIndex(runtime: { state: WorktreeMetaState }): WorktreeHostMetaIndex {
  const { state } = runtime
  const cached = indexByRuntime.get(runtime)
  if (
    cached &&
    cached.worktreeMeta === state.worktreeMeta &&
    cached.aliases === state.worktreeIdentityAliases &&
    cached.metaByIdentity === state.worktreeMetaByIdentity
  ) {
    return cached
  }
  const built = buildWorktreeHostMetaIndex(state)
  indexByRuntime.set(runtime, built)
  return built
}

function scanAllWorktreeMetaForHost(
  state: WorktreeMetaState,
  executionHostId: ExecutionHostId,
  repoId?: string
): Record<string, WorktreeMeta> {
  const { worktreeMeta, worktreeIdentityAliases: aliases, worktreeMetaByIdentity } = state
  const projected: Record<string, WorktreeMeta> = {}
  const isRemoteHost = executionHostId !== LOCAL_EXECUTION_HOST_ID
  const repoPrefix = repoId !== undefined ? `${repoId}${WORKTREE_ID_SEPARATOR}` : undefined
  for (const worktreeId in worktreeMeta) {
    if (
      !Object.hasOwn(worktreeMeta, worktreeId) ||
      (repoId !== undefined && !matchesRepoId(worktreeId, repoId, repoPrefix!)) ||
      (isRemoteHost && isLocalOnlyWorktreeMetaId(worktreeId))
    ) {
      continue
    }
    const meta = worktreeMeta[worktreeId]!
    if (!meta.hostId || meta.hostId === executionHostId) {
      projected[worktreeId] = meta
    }
  }
  if (!aliases) {
    return projected
  }
  const hostPrefix = composeWorktreeHostIdentity(executionHostId, '')
  const hostRepoPrefix = repoPrefix !== undefined ? `${hostPrefix}${repoPrefix}` : undefined
  const hostExactRepo = repoId !== undefined ? `${hostPrefix}${repoId}` : undefined
  for (const alias in aliases) {
    if (!Object.hasOwn(aliases, alias)) {
      continue
    }
    if (hostRepoPrefix !== undefined) {
      if (!alias.startsWith(hostRepoPrefix) && alias !== hostExactRepo) {
        continue
      }
    } else if (!alias.startsWith(hostPrefix)) {
      continue
    }
    const worktreeId = alias.slice(hostPrefix.length)
    if (!worktreeId || (isRemoteHost && isLocalOnlyWorktreeMetaId(worktreeId))) {
      continue
    }
    const identityKey = resolveAliasIdentityKey(state, alias)
    const meta = identityKey ? worktreeMetaByIdentity?.[identityKey] : undefined
    if (!meta || (meta.hostId && meta.hostId !== executionHostId)) {
      continue
    }
    projected[worktreeId] =
      meta.hostId === executionHostId ? meta : { ...meta, hostId: executionHostId }
  }
  return projected
}

function projectFromIndex(
  state: WorktreeMetaState,
  index: WorktreeHostMetaIndex,
  executionHostId: ExecutionHostId,
  repoId?: string
): Record<string, WorktreeMeta> {
  const { worktreeMeta, worktreeMetaByIdentity } = state
  const projected: Record<string, WorktreeMeta> = {}
  const isRemoteHost = executionHostId !== LOCAL_EXECUTION_HOST_ID
  const addMetaIds = (ids: readonly string[] | undefined): void => {
    if (!ids) {
      return
    }
    for (const worktreeId of ids) {
      if (isRemoteHost && isLocalOnlyWorktreeMetaId(worktreeId)) {
        continue
      }
      const meta = worktreeMeta[worktreeId]
      if (meta && (!meta.hostId || meta.hostId === executionHostId)) {
        projected[worktreeId] = meta
      }
    }
  }
  if (repoId !== undefined) {
    addMetaIds(index.metaIdsByRepoId.get(repoId))
  } else {
    addMetaIds(index.metaIdsByHost.get(executionHostId))
    addMetaIds(index.metaIdsByHost.get(''))
  }
  const hostAliases = index.aliasesByHost.get(executionHostId)
  const aliasEntries = repoId !== undefined ? hostAliases?.byRepo.get(repoId) : hostAliases?.all
  if (aliasEntries) {
    for (const { alias, worktreeId } of aliasEntries) {
      if (isRemoteHost && isLocalOnlyWorktreeMetaId(worktreeId)) {
        continue
      }
      const identityKey = resolveAliasIdentityKey(state, alias)
      const meta = identityKey ? worktreeMetaByIdentity?.[identityKey] : undefined
      if (!meta || (meta.hostId && meta.hostId !== executionHostId)) {
        continue
      }
      projected[worktreeId] =
        meta.hostId === executionHostId ? meta : { ...meta, hostId: executionHostId }
    }
  }
  return projected
}

function assertIndexedMatchesScan(
  actual: Record<string, WorktreeMeta>,
  expected: Record<string, WorktreeMeta>,
  executionHostId: ExecutionHostId,
  repoId: string | undefined
): void {
  const actualKeys = Object.keys(actual)
  const expectedKeys = Object.keys(expected)
  if (actualKeys.length !== expectedKeys.length) {
    throw new Error(
      `[worktree-host-meta-index] oracle mismatch for host=${executionHostId} repo=${repoId ?? '*'}: actual=${actualKeys.length} expected=${expectedKeys.length}`
    )
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(actual, key)) {
      throw new Error(
        `[worktree-host-meta-index] oracle missing key ${key} for host=${executionHostId} repo=${repoId ?? '*'}`
      )
    }
    const left = actual[key]
    const right = expected[key]
    if (left !== right && JSON.stringify(left) !== JSON.stringify(right)) {
      throw new Error(
        `[worktree-host-meta-index] oracle value mismatch for key=${key} host=${executionHostId} repo=${repoId ?? '*'}`
      )
    }
  }
}

export function getAllWorktreeMetaForHost(
  runtime: { state: WorktreeMetaState },
  executionHostId: ExecutionHostId,
  repoId?: string
): Record<string, WorktreeMeta> {
  if (!trackedRuntimes.has(runtime) || repoId === '') {
    return scanAllWorktreeMetaForHost(runtime.state, executionHostId, repoId)
  }
  const index = getOrBuildIndex(runtime)
  const projected = projectFromIndex(runtime.state, index, executionHostId, repoId)
  if (
    (import.meta.env.MODE === 'test' || import.meta.env.MODE === 'e2e') &&
    index.totalEntries <= ORACLE_MAX_ENTRIES
  ) {
    assertIndexedMatchesScan(
      projected,
      scanAllWorktreeMetaForHost(runtime.state, executionHostId, repoId),
      executionHostId,
      repoId
    )
  }
  return projected
}
