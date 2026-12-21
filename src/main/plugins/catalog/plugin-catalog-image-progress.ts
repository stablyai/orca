import {
  isSameGitRepository,
  type PluginMarketplace
} from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginImageCache } from '../media/plugin-image-cache'
import type { CatalogFetchState } from './plugin-catalog-fetch-round'
import type { CatalogImage } from './plugin-catalog-image-extraction'
import { cacheMarketplaceImages } from './plugin-marketplace-provenance'

// Manifest discovery can insert earlier images on a later pass. A path with conflicting
// hashes also needs its original bytes for each check.
export function canCacheCatalogPrefix(index: PluginMarketplace, url: string): boolean {
  const hashes = new Map<string, string>()
  for (const entry of index.plugins) {
    if (
      entry.source.path &&
      !entry.releases?.[0]?.images &&
      isSameGitRepository(entry.source.url, url)
    ) {
      return false
    }
    for (const release of entry.releases ?? []) {
      const images = release.images
      if (!images) {
        continue
      }
      for (const image of [images.icon, images.cover, ...(images.screenshots ?? [])]) {
        if (!image) {
          continue
        }
        const previous = hashes.get(image.path)
        if (previous && previous !== image.sha256) {
          return false
        }
        hashes.set(image.path, image.sha256)
      }
    }
  }
  return true
}

export class CatalogImagePrefix {
  readonly cachedSizes = new Map<CatalogImage, number>()
  private readonly pending = new Map<CatalogImage, Buffer>()

  constructor(private readonly cache: PluginImageCache) {}

  add(image: CatalogImage, bytes: Buffer): void {
    this.pending.set(image, bytes)
  }

  async flush(state: CatalogFetchState): Promise<void> {
    const writes: Buffer[] = []
    for (const [image, bytes] of this.pending) {
      if (!state.reusedImages?.delete(bytes)) {
        writes.push(bytes)
      }
      this.cachedSizes.set(image, bytes.byteLength)
      state.files.set(image.path, { size: bytes.byteLength, bytes: null, released: true })
    }
    this.pending.clear()
    await cacheMarketplaceImages(this.cache, writes)
  }
}
