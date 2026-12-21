import { describe, expect, it, vi } from 'vitest'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import { pluginMarketplaceListingSchema } from '../../../shared/plugins/catalog/plugin-marketplace'
import { sha256Hex } from '../media/plugin-image-cache'
import {
  extractBatchedMarketplaceImages,
  type CatalogLoadState
} from './plugin-catalog-batched-images'
import { createCatalogBufferMemo, extractCatalogImages } from './plugin-catalog-image-extraction'

/** A PNG header padded to `totalBytes`, unique per `seed`; headers are all extraction parses. */
function paddedPng(width: number, height: number, seed: number, totalBytes: number): Buffer {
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

// 63 one-MiB covers and one 100 KiB short leave 100 KiB of the 64 MiB catalog budget, so the 65th
// plugin's cover is past it; the 66th lists the same picture at another path.
const covers = Array.from({ length: 65 }, (_, index) =>
  paddedPng(800, 500, index, 1024 * 1024 - (index === 63 ? 100 * 1024 : 0))
)
covers.push(covers[64]!)
const files = new Map(covers.map((bytes, index) => [`assets/p${index}/cover.png`, bytes]))
const marketplace = pluginMarketplaceListingSchema.parse({
  name: 'Catalog',
  owner: 'acme',
  plugins: covers.map((bytes, index) => ({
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
        images: {
          cover: {
            path: `assets/p${index}/cover.png`,
            alt: `Plugin ${index}`,
            sha256: sha256Hex(bytes),
            width: 800,
            height: 500
          }
        }
      }
    ]
  }))
})

describe('extractCatalogImages past its image budget', () => {
  it('keeps a cover the budget refuses listed and unread when blobs can be fetched later', async () => {
    const reads: string[] = []
    const readBlob = async (path: string, maxBytes: number): Promise<Buffer | null> => {
      reads.push(path)
      const bytes = files.get(path)
      return bytes && bytes.byteLength <= maxBytes ? bytes : null
    }

    const kept = await extractCatalogImages(
      marketplace,
      readBlob,
      undefined,
      undefined,
      (_path, maxBytes, ruleMaxBytes) => maxBytes < ruleMaxBytes
    )

    expect(kept.marketplace.plugins[64]?.releases?.[0]?.images?.cover?.sha256).toBe(
      sha256Hex(covers[64]!)
    )
    expect(kept.marketplace.plugins[65]?.releases?.[0]?.images?.cover?.sha256).toBe(
      sha256Hex(covers[64]!)
    )
    expect(kept.images).toHaveLength(64)
    // Read once at the budget left, as on main, and not again for the same picture elsewhere.
    expect(reads.filter((path) => path.startsWith('assets/p64/'))).toHaveLength(1)
    expect(reads).not.toContain('assets/p65/cover.png')

    const dropped = await extractCatalogImages(marketplace, readBlob)
    expect(dropped.marketplace.plugins[64]?.releases?.[0]?.images).toBeUndefined()
  })

  it('drops a screenshot absent from the commit even after the image budget shrinks below its limit', async () => {
    const missingPath = 'assets/missing/shot.png'
    const withMissing = {
      ...marketplace,
      plugins: [
        ...marketplace.plugins.slice(0, 65),
        {
          ...marketplace.plugins[0]!,
          id: 'acme.missing',
          releases: [
            {
              ...marketplace.plugins[0]!.releases![0]!,
              images: {
                screenshots: [
                  {
                    path: missingPath,
                    alt: 'Missing screenshot',
                    sha256: '1'.repeat(64),
                    width: 1280,
                    height: 800
                  }
                ]
              }
            }
          ]
        }
      ]
    }
    const state: CatalogLoadState = {
      files: new Map([
        ...covers
          .slice(0, 64)
          .map(
            (bytes, index) =>
              [`assets/p${index}/cover.png`, { size: bytes.byteLength, bytes }] as const
          ),
        [missingPath, null]
      ]),
      listed: new Map(),
      failed: new Set(),
      memo: createCatalogBufferMemo(),
      objects: new Map([
        ...covers
          .slice(0, 65)
          .map((_bytes, index) => [`assets/p${index}/cover.png`, 'a'.repeat(40)] as const),
        [missingPath, null]
      ]),
      commitBlobCount: {},
      blobFetcher: {
        fetchObjects: vi.fn(async () => {
          throw new GitCommandTimeoutError(120_000)
        }),
        fetchBlobsUpTo: vi.fn()
      },
      missedImageHashes: new Set()
    }

    const extracted = await extractBatchedMarketplaceImages(
      withMissing,
      '/repo',
      'c'.repeat(40),
      'https://git.example.com/acme/catalog.git',
      state
    )

    expect(extracted?.marketplace.plugins[64]?.releases?.[0]?.images?.cover?.sha256).toBe(
      sha256Hex(covers[64]!)
    )
    expect(extracted?.marketplace.plugins[65]?.releases?.[0]?.images).toBeUndefined()
  })
})
