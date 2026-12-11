import { describe, expect, it } from 'vitest'
import { pluginMarketplaceListingSchema } from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginCatalogImages } from '../../../shared/plugins/images/plugin-image-fields'
import { sha256Hex } from '../media/plugin-image-cache'
import { extractCatalogImages } from './plugin-catalog-image-extraction'

function makePng(width: number, height: number, totalBytes = 80): Buffer {
  const bytes = Buffer.alloc(totalBytes)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes.write('IDAT', 37, 'ascii')
  return bytes
}

function makeMarketplace(entries: PluginCatalogImages[]) {
  return pluginMarketplaceListingSchema.parse({
    name: 'Catalog',
    owner: 'acme',
    plugins: entries.map((images, index) => ({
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
          images
        }
      ]
    }))
  })
}

describe('extractCatalogImages per-kind and metadata validation caching', () => {
  it('re-validates cached blobs per kind and dimensions without re-reading', async () => {
    const coverBytes = makePng(800, 500)
    const sha256 = sha256Hex(coverBytes)
    const marketplace = makeMarketplace([
      {
        cover: { path: 'assets/p0/cover.png', alt: 'Cover 0', sha256, width: 800, height: 500 }
      },
      {
        icon: { path: 'assets/p1/icon.png', alt: 'Bad icon', sha256, width: 800, height: 500 },
        cover: {
          path: 'assets/p1/cover-bad-dims.png',
          alt: 'Mismatched dims',
          sha256,
          width: 1600,
          height: 1000
        },
        screenshots: [
          { path: 'assets/p1/shot.png', alt: 'Too small shot', sha256, width: 800, height: 500 }
        ]
      },
      {
        cover: { path: 'assets/p2/cover.png', alt: 'Cover 2', sha256, width: 800, height: 500 }
      }
    ])

    let reads = 0
    const readBlob = async (): Promise<Buffer | null> => {
      reads += 1
      return coverBytes
    }

    const extracted = await extractCatalogImages(marketplace, readBlob)

    expect(extracted.marketplace.plugins[0]?.releases?.[0]?.images?.cover?.sha256).toBe(sha256)
    expect(extracted.marketplace.plugins[1]?.releases?.[0]?.images).toBeUndefined()
    expect(extracted.marketplace.plugins[2]?.releases?.[0]?.images?.cover?.sha256).toBe(sha256)
    expect(extracted.images).toHaveLength(1)
    expect(reads).toBe(1)
  })

  it('does not let a rejected icon check poison a valid cover with the same sha256', async () => {
    const coverBytes = makePng(800, 500)
    const sha256 = sha256Hex(coverBytes)
    const marketplace = makeMarketplace([
      {
        icon: { path: 'assets/cover.png', alt: 'Invalid icon', sha256, width: 800, height: 500 },
        cover: { path: 'assets/cover.png', alt: 'Valid cover', sha256, width: 800, height: 500 }
      }
    ])

    const extracted = await extractCatalogImages(marketplace, async () => coverBytes)

    expect(extracted.marketplace.plugins[0]?.releases?.[0]?.images?.icon).toBeUndefined()
    expect(extracted.marketplace.plugins[0]?.releases?.[0]?.images?.cover?.sha256).toBe(sha256)
    expect(extracted.images).toHaveLength(1)
  })

  it('does not let an unreadable path poison a valid path with the same sha256', async () => {
    const coverBytes = makePng(800, 500)
    const sha256 = sha256Hex(coverBytes)
    const marketplace = makeMarketplace([
      {
        cover: { path: 'assets/missing.png', alt: 'Missing', sha256, width: 800, height: 500 }
      },
      {
        cover: { path: 'assets/valid.png', alt: 'Valid', sha256, width: 800, height: 500 }
      }
    ])

    const readBlob = async (path: string): Promise<Buffer | null> =>
      path === 'assets/valid.png' ? coverBytes : null

    const extracted = await extractCatalogImages(marketplace, readBlob)

    expect(extracted.marketplace.plugins[0]?.releases?.[0]?.images).toBeUndefined()
    expect(extracted.marketplace.plugins[1]?.releases?.[0]?.images?.cover?.sha256).toBe(sha256)
    expect(extracted.images).toHaveLength(1)
  })
})
