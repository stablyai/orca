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
  private readonly retryAtPublish = new Set<CatalogImage>()

  constructor(private readonly cache: PluginImageCache) {}

  add(image: CatalogImage, bytes: Buffer): void {
    if (!this.retryAtPublish.has(image)) {
      this.pending.set(image, bytes)
    }
  }

  async flush(state: CatalogFetchState): Promise<void> {
    const writes = Array.from(this.pending.values()).filter(
      (bytes) => !state.reusedImages?.has(bytes)
    )
    const cached = await cacheMarketplaceImages(this.cache, writes)
    for (const [image, bytes] of this.pending) {
      if (!state.reusedImages?.delete(bytes) && !cached.has(bytes)) {
        // Leave failed writes in the normal final batch without retrying on every pass.
        this.retryAtPublish.add(image)
        continue
      }
      this.cachedSizes.set(image, bytes.byteLength)
      state.files.set(image.path, { size: bytes.byteLength, bytes: null, released: true })
    }
    this.pending.clear()
    if (cached.size > 0 && this.cachedSizes.size < state.files.size) {
      detachSparseCatalogBatches(state, cached)
    }
  }
}

// Git returns one buffer per batch. A failed write or a rejected image can pin all its siblings.
function detachSparseCatalogBatches(state: CatalogFetchState, cached: ReadonlySet<Buffer>): void {
  const retained = new Map<ArrayBufferLike, number>()
  for (const { buffer } of cached) {
    if (buffer.byteLength > Buffer.poolSize) {
      retained.set(buffer, 0)
    }
  }
  if (retained.size === 0) {
    return
  }
  for (const file of state.files.values()) {
    if (file?.bytes) {
      const { buffer, byteLength } = file.bytes
      const size = retained.get(buffer)
      if (size !== undefined) {
        retained.set(buffer, size + byteLength)
      }
    }
  }
  for (const file of state.files.values()) {
    if (!file?.bytes || state.reusedImages?.has(file.bytes)) {
      continue
    }
    const { buffer } = file.bytes
    const size = retained.get(buffer)
    if (size !== undefined && size < buffer.byteLength / 2) {
      file.bytes = Buffer.from(file.bytes)
    }
  }
}
