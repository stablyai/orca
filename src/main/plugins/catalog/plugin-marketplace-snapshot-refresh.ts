import type { PluginMarketplaceFetchResult } from './plugin-marketplace-fetch'
import { validateMarketplaceProvenance } from './plugin-marketplace-provenance'
import { schedulePruneMarketplaceImageCache } from './plugin-marketplace-image-prune'
import type { PluginImageCache } from '../media/plugin-image-cache'
import type { PluginCatalogRepositoryStore } from './plugin-catalog-repository'
import type {
  CatalogRepositorySlot,
  PluginMarketplaceCachedSnapshot,
  PluginMarketplaceRegisteredSource,
  PluginMarketplaceStore
} from './plugin-marketplace-store'

export type MarketplaceFetcher = (
  source: PluginMarketplaceRegisteredSource
) => Promise<PluginMarketplaceFetchResult>

/** What a refresh writes through: the snapshot store, retained repositories and image cache. */
export type MarketplaceSnapshotWriter = {
  store: PluginMarketplaceStore
  repositories: PluginCatalogRepositoryStore | null
  fetcher?: MarketplaceFetcher
  repositorySweep?: Promise<void>
  imageCache: PluginImageCache | null
}

/** Fetches and writes the source's snapshot, then prunes artwork no snapshot declares. */
export async function refreshMarketplaceSnapshot(
  writer: MarketplaceSnapshotWriter,
  source: PluginMarketplaceRegisteredSource,
  register: () =>
    | PluginMarketplaceRegisteredSource
    | Promise<PluginMarketplaceRegisteredSource> = () => source
): Promise<PluginMarketplaceCachedSnapshot> {
  const { store, repositories, fetcher, repositorySweep, imageCache } = writer
  const save = async (
    fetched: PluginMarketplaceFetchResult,
    catalogRepository?: CatalogRepositorySlot
  ) => {
    validateMarketplaceProvenance(source, fetched)
    const snapshot = await store.writeSnapshot({
      source: await register(),
      ...fetched,
      catalogRepository
    })
    schedulePruneMarketplaceImageCache(store, imageCache)
    return snapshot
  }
  if (fetcher) {
    return save(await fetcher(source))
  }
  await repositorySweep
  const published = await store.readSnapshot(source.id).catch(() => null)
  // Why lazy: the Git fetch helpers load on the first refresh, not at startup.
  const { fetchPluginMarketplace } = await import('./plugin-marketplace-fetch')
  return fetchPluginMarketplace(source, { repositories: repositories!, published }, save)
}
