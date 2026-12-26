import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../terminal/surface/layout-cache-oracle-gate'

export type CachedWorktreeHost = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

export function cachedWorktreeHostId(worktree: CachedWorktreeHost): ExecutionHostId | null {
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  return runtimeOwner
    ? toRuntimeExecutionHostId(runtimeOwner)
    : (parseExecutionHostId(worktree.hostId)?.id ?? null)
}

const NO_TWIN_LISTINGS_ROUTE_TOKEN = 'no-twin-listings'
const EMPTY_TWIN_REPOS: ReadonlySet<string> = new Set()
const EMPTY_TWIN_HOSTS: ReadonlyMap<string, string> = new Map()
/** Cap incremental route-invalidation/diff sets so bulk catalog churn falls back to one whole rebuild. */
export const MAX_INCREMENTAL_ROUTE_KEYS = 64

type TwinRouteListingToken = {
  readonly kind: 'twin-route-listing'
  readonly key: string
  readonly hostsByWorktreeId: ReadonlyMap<string, string>
}

function isTwinRouteListingToken(value: unknown): value is TwinRouteListingToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'twin-route-listing'
  )
}

/** Worktree IDs whose twin-repo host listings changed between two tokens; null when a full route check is required. */
export function diffTwinRouteListingTokens(
  previous: unknown,
  next: unknown
): ReadonlySet<string> | null {
  if (previous === next) {
    return EMPTY_TWIN_REPOS
  }
  const prevMap =
    previous === NO_TWIN_LISTINGS_ROUTE_TOKEN
      ? EMPTY_TWIN_HOSTS
      : isTwinRouteListingToken(previous)
        ? previous.hostsByWorktreeId
        : null
  const nextMap =
    next === NO_TWIN_LISTINGS_ROUTE_TOKEN
      ? EMPTY_TWIN_HOSTS
      : isTwinRouteListingToken(next)
        ? next.hostsByWorktreeId
        : null
  if (!prevMap || !nextMap) {
    return null
  }
  const changed = new Set<string>()
  for (const [id, hosts] of prevMap) {
    if (nextMap.get(id) !== hosts) {
      changed.add(id)
      if (changed.size > MAX_INCREMENTAL_ROUTE_KEYS) {
        return null
      }
    }
  }
  for (const [id, hosts] of nextMap) {
    if (!prevMap.has(id) || prevMap.get(id) !== hosts) {
      changed.add(id)
      if (changed.size > MAX_INCREMENTAL_ROUTE_KEYS) {
        return null
      }
    }
  }
  return changed
}

type TwinRepoTokenStore = {
  getRepos?: () => readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  onStateWritten?: (listener: (domains?: readonly string[]) => void) => (() => void) | undefined
}

type CachedTwinRepoSet = {
  twins: ReadonlySet<string>
  twinKey: string
  dirty: boolean
  lastToken: TwinRouteListingToken | null
}

const twinRepoSetByStore = new WeakMap<TwinRepoTokenStore, CachedTwinRepoSet>()
const twinListingTokenCache = new WeakMap<
  readonly CachedWorktreeHost[],
  { twinKey: string; token: string | TwinRouteListingToken }
>()

function computeTwinRepoSet(repos: readonly Pick<Repo, 'id'>[]): {
  twins: ReadonlySet<string>
  twinKey: string
} {
  if (repos.length < 2) {
    return { twins: EMPTY_TWIN_REPOS, twinKey: '' }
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
  return twins.size === 0
    ? { twins: EMPTY_TWIN_REPOS, twinKey: '' }
    : { twins, twinKey: [...twins].sort().join('\u0000') }
}

function readTwinRepoSet(
  store: TwinRepoTokenStore
): { twins: ReadonlySet<string>; twinKey: string } | null {
  let entry = twinRepoSetByStore.get(store)
  if (!entry) {
    if (typeof store.onStateWritten !== 'function') {
      const repos = store.getRepos?.()
      return repos ? computeTwinRepoSet(repos) : null
    }
    const created: CachedTwinRepoSet = {
      twins: EMPTY_TWIN_REPOS,
      twinKey: '',
      dirty: true,
      lastToken: null
    }
    store.onStateWritten((domains) => {
      if (!domains || domains.includes('repos')) {
        created.dirty = true
      }
    })
    twinRepoSetByStore.set(store, created)
    entry = created
  }
  if (entry.dirty) {
    const repos = store.getRepos?.()
    if (!repos) {
      return null
    }
    const next = computeTwinRepoSet(repos)
    entry.twins = next.twins
    entry.twinKey = next.twinKey
    entry.dirty = false
  } else if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    const freshRepos = store.getRepos?.()
    if (freshRepos) {
      const fresh = computeTwinRepoSet(freshRepos)
      if (fresh.twinKey !== entry.twinKey) {
        failMainLayoutCacheOracle('twinRepoRouteListingToken.twins', `cached=${entry.twinKey}`, [
          `cached=${entry.twinKey}`,
          `fresh=${fresh.twinKey}`
        ])
      }
    }
  }
  return entry
}

/** Stable token that moves only when twin-repo worktrees' listed hosts change; non-twin listings cannot re-home any workspace. */
export function twinRepoRouteListingToken(
  store: TwinRepoTokenStore | null,
  cachedWorktrees: readonly CachedWorktreeHost[] | null | undefined
): unknown {
  if (!cachedWorktrees || cachedWorktrees.length === 0) {
    return NO_TWIN_LISTINGS_ROUTE_TOKEN
  }
  if (!store) {
    return cachedWorktrees
  }
  const twinState = readTwinRepoSet(store)
  if (!twinState) {
    return cachedWorktrees
  }
  const { twins, twinKey } = twinState
  if (twins.size === 0) {
    return NO_TWIN_LISTINGS_ROUTE_TOKEN
  }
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
  if (hostsByWorktreeId.size === 0) {
    twinListingTokenCache.set(cachedWorktrees, { twinKey, token: NO_TWIN_LISTINGS_ROUTE_TOKEN })
    return NO_TWIN_LISTINGS_ROUTE_TOKEN
  }
  const serializedHosts = new Map<string, string>()
  const entries = [...hostsByWorktreeId.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const parts: string[] = []
  for (const [id, hosts] of entries) {
    const joined = [...hosts].sort().join(',')
    serializedHosts.set(id, joined)
    parts.push(`${id}=${joined}`)
  }
  const key = `twins:${parts.join('\u0001')}`
  const storeEntry = twinRepoSetByStore.get(store)
  const token: TwinRouteListingToken =
    storeEntry?.lastToken?.key === key
      ? storeEntry.lastToken
      : { kind: 'twin-route-listing', key, hostsByWorktreeId: serializedHosts }
  if (storeEntry) {
    storeEntry.lastToken = token
  }
  twinListingTokenCache.set(cachedWorktrees, { twinKey, token })
  return token
}
