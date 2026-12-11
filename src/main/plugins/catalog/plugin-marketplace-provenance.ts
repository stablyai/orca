import {
  OFFICIAL_MARKETPLACE_OWNER,
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource,
  isReservedPluginIdentity,
  type PluginMarketplace
} from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginMarketplaceFetchResult } from './plugin-marketplace-fetch'
import type {
  PluginMarketplaceCachedSnapshot,
  PluginMarketplaceRegisteredSource,
  PluginMarketplaceStore
} from './plugin-marketplace-store'
import type { PluginImageCache } from '../media/plugin-image-cache'
import { forgetRemovedCatalogs } from './plugin-catalog-read-state'

export type MarketplaceFetchOptions = { deferImages?: boolean }

export type MarketplaceFetcher = (
  source: PluginMarketplaceRegisteredSource,
  cachedSnapshot?: PluginMarketplaceCachedSnapshot | null,
  options?: MarketplaceFetchOptions
) => Promise<PluginMarketplaceFetchResult>

export function createDefaultMarketplaceFetcher(
  imageCache: PluginImageCache | null
): MarketplaceFetcher {
  return async (source, cachedSnapshot, fetchOptions) =>
    (await import('./plugin-marketplace-fetch')).fetchPluginMarketplace(source, {
      cachedSnapshot: cachedSnapshot ?? null,
      imageCache,
      ...(fetchOptions?.deferImages ? { deferImages: true } : {})
    })
}

export async function saveMarketplaceSnapshot(
  store: PluginMarketplaceStore,
  source: PluginMarketplaceRegisteredSource,
  fetched: PluginMarketplaceFetchResult,
  cache: PluginImageCache | null
): Promise<PluginMarketplaceCachedSnapshot> {
  const snapshot = await store.writeSnapshot({ source, ...fetched })
  void pruneMarketplaceImageCache(store, cache).catch(() => undefined)
  return snapshot
}

export async function readMarketplaceSnapshots(
  sources: readonly PluginMarketplaceRegisteredSource[],
  store: PluginMarketplaceStore
): Promise<
  { source: PluginMarketplaceRegisteredSource; snapshot: PluginMarketplaceCachedSnapshot }[]
> {
  const snapshots = await Promise.all(
    sources.map(async (source) => ({ source, snapshot: await store.readSnapshot(source.id) }))
  )
  return snapshots.filter(
    (
      candidate
    ): candidate is {
      source: PluginMarketplaceRegisteredSource
      snapshot: PluginMarketplaceCachedSnapshot
    } => candidate.snapshot !== null
  )
}

function collectSnapshotImageHashes(marketplace: PluginMarketplace, target: Set<string>): void {
  for (const plugin of marketplace.plugins) {
    for (const release of plugin.releases ?? []) {
      const images = release.images
      if (!images) {
        continue
      }
      if (images.icon) {
        target.add(images.icon.sha256)
      }
      if (images.cover) {
        target.add(images.cover.sha256)
      }
      for (const shot of images.screenshots ?? []) {
        target.add(shot.sha256)
      }
    }
  }
}

export async function allSnapshotImagesCached(
  marketplace: PluginMarketplace,
  cache: PluginImageCache | null
): Promise<boolean> {
  if (!cache) {
    return true
  }
  const hashes = new Set<string>()
  collectSnapshotImageHashes(marketplace, hashes)
  for (const sha256 of hashes) {
    if (!(await cache.has(sha256))) {
      return false
    }
  }
  return true
}

export async function pruneMarketplaceImageCache(
  store: PluginMarketplaceStore,
  cache: PluginImageCache | null
): Promise<void> {
  if (!cache) {
    return
  }
  const sources = await store.listSources()
  forgetRemovedCatalogs(new Set(sources.map(({ source }) => source.url)))
  const retain = new Set<string>()
  for (const source of sources) {
    // Abort pruning if any snapshot cannot be read so live catalog images are never evicted.
    const snapshot = await store.readSnapshot(source.id)
    if (snapshot?.schemaVersion !== 2) {
      continue
    }
    collectSnapshotImageHashes(snapshot.marketplace, retain)
  }
  await cache.prune(retain)
}

export async function cacheValidatedMarketplace(
  source: PluginMarketplaceRegisteredSource,
  fetched: PluginMarketplaceFetchResult,
  cache: PluginImageCache | null
): Promise<PluginMarketplaceFetchResult> {
  validateMarketplaceProvenance(source, fetched)
  if (cache) {
    await Promise.all(
      (fetched.images ?? []).map((image) =>
        cache.put(image).catch((error: unknown) => {
          console.warn('[plugins] could not cache marketplace image:', error)
          return null
        })
      )
    )
  }
  return fetched
}

export function validateMarketplaceProvenance(
  source: PluginMarketplaceRegisteredSource,
  fetched: PluginMarketplaceFetchResult
): void {
  const official = isOfficialMarketplaceGitSource(source.source.url)
  if (official && fetched.marketplace.owner.toLowerCase() !== OFFICIAL_MARKETPLACE_OWNER) {
    throw new Error('official marketplace metadata has an unexpected owner')
  }
  for (const entry of fetched.marketplace.plugins) {
    if (!isReservedPluginIdentity(entry.id)) {
      continue
    }
    if (!official) {
      throw new Error(
        `${entry.id} uses a name reserved for official Orca plugins; only Orca's official catalog may list it`
      )
    }
    if (!isOfficialOrganizationGitSource(entry.source.url)) {
      throw new Error(
        `reserved plugin identity ${entry.id} must resolve to the stablyai organization`
      )
    }
  }
}
