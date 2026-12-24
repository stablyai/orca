import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { getWslDiscoveryRevision } from '../../../wsl/discovery/wsl-discovery-change'
import { getCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { getUncHostApprovalRevision } from './unc-host-approval'

const ALLOWED_ROOT_DOMAINS = new Set([
  'repos',
  'projects',
  'projectGroups',
  'folderWorkspaces',
  'bots',
  'settings'
])

export type CachedAllowedRoots = {
  revision: number
  settings: ReturnType<RuntimeStore['getSettings']>
  platform: NodeJS.Platform
  cwd: string
  wslRevision: number
  uncApprovalRevision: number
  wslHomes: readonly (readonly [string, string])[]
  roots: readonly string[]
}

export type AllowedRootsStoreCache = {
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
      }
    })
  }
  return entry
}

export function readValidCachedAllowedRoots(
  cache: AllowedRootsStoreCache | null,
  settings: ReturnType<RuntimeStore['getSettings']>,
  platform: NodeJS.Platform,
  cwd: string,
  wslRevision: number,
  uncApprovalRevision: number
): readonly string[] | null {
  const cached = cache?.cached
  if (
    !cache ||
    !cached ||
    cached.revision !== cache.revision ||
    cached.settings !== settings ||
    cached.platform !== platform ||
    cached.cwd !== cwd ||
    cached.wslRevision !== wslRevision ||
    cached.uncApprovalRevision !== uncApprovalRevision ||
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
    uncApprovalRevision: number
    wslHomes: ReadonlyMap<string, string>
    roots: readonly string[]
  }
): void {
  if (
    !cache ||
    cache.revision !== snapshot.startRevision ||
    store.getSettings() !== snapshot.settings ||
    process.platform !== snapshot.platform ||
    process.cwd() !== snapshot.cwd ||
    getWslDiscoveryRevision() !== snapshot.wslRevision ||
    getUncHostApprovalRevision() !== snapshot.uncApprovalRevision
  ) {
    return
  }
  cache.cached = {
    revision: snapshot.startRevision,
    settings: snapshot.settings,
    platform: snapshot.platform,
    cwd: snapshot.cwd,
    wslRevision: snapshot.wslRevision,
    uncApprovalRevision: snapshot.uncApprovalRevision,
    wslHomes: Array.from(snapshot.wslHomes.entries()),
    roots: snapshot.roots
  }
}
