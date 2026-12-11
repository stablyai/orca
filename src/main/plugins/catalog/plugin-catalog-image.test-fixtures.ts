import {
  pluginMarketplaceListingSchema,
  type PluginMarketplace
} from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginCatalogImages } from '../../../shared/plugins/images/plugin-image-fields'

/** A PNG header padded to `totalBytes`, unique per `seed`; headers are all extraction parses. */
export function paddedPng(width: number, height: number, seed: number, totalBytes: number): Buffer {
  const bytes = Buffer.alloc(totalBytes)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes.write('IDAT', 37, 'ascii')
  bytes.writeUInt32BE(seed, 64)
  return bytes
}

/** Catalog JSON with one data plugin per entry, whose single release lists those images. */
export function catalogJsonWithImages(images: PluginCatalogImages[]) {
  return {
    name: 'Catalog',
    owner: 'acme',
    plugins: images.map((releaseImages, index) => ({
      id: `acme.p${index}`,
      categories: [],
      source: { kind: 'git', url: `https://git.example.com/acme/p${index}.git`, ref: 'main' },
      releases: [
        {
          version: '1.0.0',
          commit: 'a'.repeat(40),
          contentHash: 'b'.repeat(64),
          execution: 'data',
          minimumOrca: '1.0.0',
          images: releaseImages
        }
      ]
    }))
  }
}

export function catalogWithImages(images: PluginCatalogImages[]): PluginMarketplace {
  return pluginMarketplaceListingSchema.parse(catalogJsonWithImages(images))
}
