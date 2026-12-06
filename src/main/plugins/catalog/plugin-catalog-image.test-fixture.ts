import { createHash } from 'node:crypto'
import type { PluginCatalogRelease } from '../../../shared/plugins/catalog/plugin-catalog-release'
import type { PluginMarketplaceEntry } from '../../../shared/plugins/catalog/plugin-marketplace'

/** Header-valid PNG data of a chosen byte size; distinct seeds give distinct hashes. */
export function pngImageBytes(width: number, height: number, size = 128, seed = 0): Buffer {
  const bytes = Buffer.alloc(size)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes[24] = 8
  bytes[25] = 6
  bytes.writeUInt32BE(size - 45, 33)
  bytes.write('IDAT', 37)
  bytes.writeUInt32BE(seed, 41)
  return bytes
}

export function catalogImageFixture(path: string, bytes: Buffer) {
  return {
    path,
    alt: 'Plugin preview',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20)
  }
}

export function catalogEntryFixture(
  id: string,
  source: PluginMarketplaceEntry['source'],
  images?: PluginCatalogRelease['images']
): PluginMarketplaceEntry {
  return {
    id,
    categories: ['language-packs'],
    source,
    releases: [
      {
        version: '1.0.0',
        minimumOrca: '1.4.0',
        execution: 'data',
        commit: 'a'.repeat(40),
        contentHash: 'b'.repeat(64),
        types: ['interface-language'],
        ...(images ? { images } : {})
      }
    ]
  }
}
