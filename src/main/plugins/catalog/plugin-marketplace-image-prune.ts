import type { PluginMarketplaceStore } from './plugin-marketplace-store'
import type { PluginImageCache } from '../media/plugin-image-cache'

/**
 * Prunes cached artwork that no catalog snapshot on disk declares. Every snapshot counts, not only
 * registered sources', so a team catalog's artwork stays until its snapshot is reclaimed. The cache
 * keeps fresh unreferenced images (previews) for its grace window and enforces its byte cap.
 */
export async function pruneMarketplaceImageCache(
  store: Pick<PluginMarketplaceStore, 'snapshotSourceIds' | 'readSnapshot'>,
  cache: PluginImageCache | null
): Promise<void> {
  if (!cache) {
    return
  }
  const retain = new Set<string>()
  for (const sourceId of await store.snapshotSourceIds()) {
    // Why no catch: an unreadable snapshot aborts the prune so live artwork is never evicted.
    const snapshot = await store.readSnapshot(sourceId)
    // Why v2 only: v1 entries declare no release artwork.
    if (snapshot?.schemaVersion !== 2) {
      continue
    }
    for (const plugin of snapshot.marketplace.plugins) {
      for (const release of plugin.releases ?? []) {
        const images = release.images
        if (images?.icon) {
          retain.add(images.icon.sha256)
        }
        if (images?.cover) {
          retain.add(images.cover.sha256)
        }
        for (const shot of images?.screenshots ?? []) {
          retain.add(shot.sha256)
        }
      }
    }
  }
  await cache.prune(retain)
}

/** Background on purpose: a prune lists the cache directory and must not delay its caller. */
export function schedulePruneMarketplaceImageCache(
  store: Pick<PluginMarketplaceStore, 'snapshotSourceIds' | 'readSnapshot'>,
  cache: PluginImageCache | null
): void {
  void pruneMarketplaceImageCache(store, cache).catch((error: unknown) => {
    console.warn('[plugins] could not prune catalog artwork:', error)
  })
}
