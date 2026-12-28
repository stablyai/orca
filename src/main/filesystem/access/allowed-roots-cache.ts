import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getWslDiscoveryRevision } from '../../wsl/discovery/wsl-discovery-change'
import { getCachedWslHome } from '../../wsl/discovery/wsl-home-cache'

const ALLOWED_ROOT_DOMAINS = new Set([
  'repos',
  'projects',
  'projectGroups',
  'folderWorkspaces',
  'settings'
])

export type CachedAllowedRoots = {
  revision: number
  settings: ReturnType<RuntimeStore['getSettings']>
  platform: NodeJS.Platform
  cwd: string
  wslRevision: number
  wslHomes: readonly (readonly [string, string | undefined])[]
  roots: readonly string[]
}

export type AllowedRootsBatch = {
  scope: string
  pending?: Promise<unknown>
  cached?: CachedAllowedRoots
}

export type DeferredRootsRefresh = {
  assertReadCurrent: () => void
  batch: AllowedRootsBatch
  homes: number
  listings: number
}

export type AllowedRootsStoreCache = {
  batch?: AllowedRootsBatch
  revision: number
  cached: CachedAllowedRoots | null
}

const allowedRootsCacheByStore = new WeakMap<RuntimeStore, AllowedRootsStoreCache>()

/** WeakMap-keyed cache entry subscribed to store writes; null for test doubles without `onStateWritten`. */
export function getStoreAllowedRootsCache(store: RuntimeStore): AllowedRootsStoreCache | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  let entry = allowedRootsCacheByStore.get(store)
  if (!entry) {
    entry = { revision: 0, cached: null }
    allowedRootsCacheByStore.set(store, entry)
    const state = entry
    store.onStateWritten((dirtyDomains, options) => {
      if (
        dirtyDomains === undefined ||
        dirtyDomains.some(
          (domain) =>
            ALLOWED_ROOT_DOMAINS.has(domain) ||
            (domain === 'worktreeMeta' && !options?.preservesTaskFolderRoots)
        )
      ) {
        state.revision += 1
        state.cached = null
        state.batch = undefined
      }
    })
  }
  return entry
}

// Share a missing home only among already queued reads with the same wake permission.
export function deferRootsRefresh(
  store: RuntimeStore,
  scope: string,
  assertReadCurrent: () => void
): DeferredRootsRefresh {
  const cache = getStoreAllowedRootsCache(store)
  const batch = cache?.batch?.scope === scope ? cache.batch : { scope }
  if (cache) {
    cache.batch = batch
  }
  return { batch, homes: 0, listings: 0, assertReadCurrent }
}

export function readValidCachedAllowedRoots(
  cache: AllowedRootsStoreCache | null,
  settings: ReturnType<RuntimeStore['getSettings']>,
  platform: NodeJS.Platform,
  cwd: string,
  wslRevision: number,
  cached = cache?.cached
): readonly string[] | null {
  if (
    !cache ||
    !cached ||
    cached.revision !== cache.revision ||
    cached.settings !== settings ||
    cached.platform !== platform ||
    cached.cwd !== cwd ||
    cached.wslRevision !== wslRevision ||
    !cached.wslHomes.every(([distro, home]) => getCachedWslHome(distro) === home)
  ) {
    return null
  }
  return cached.roots
}

export function storeCachedAllowedRoots(
  cache: AllowedRootsStoreCache | null,
  store: RuntimeStore,
  snapshot: {
    startRevision: number
    settings: ReturnType<RuntimeStore['getSettings']>
    platform: NodeJS.Platform
    cwd: string
    wslRevision: number
    wslHomes: ReadonlyMap<string, string | undefined>
    roots: readonly string[]
  },
  batch?: AllowedRootsBatch
): void {
  if (
    !cache ||
    cache.revision !== snapshot.startRevision ||
    store.getSettings() !== snapshot.settings ||
    process.platform !== snapshot.platform ||
    process.cwd() !== snapshot.cwd ||
    getWslDiscoveryRevision() !== snapshot.wslRevision
  ) {
    return
  }
  const target = batch ?? cache
  target.cached = {
    revision: snapshot.startRevision,
    settings: snapshot.settings,
    platform: snapshot.platform,
    cwd: snapshot.cwd,
    wslRevision: snapshot.wslRevision,
    wslHomes: Array.from(snapshot.wslHomes.entries()),
    roots: snapshot.roots
  }
}
