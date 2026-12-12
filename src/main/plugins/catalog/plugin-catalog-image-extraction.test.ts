import { describe, expect, it } from 'vitest'
import { sha256Hex } from '../media/plugin-image-cache'
import { extractCatalogImages } from './plugin-catalog-image-extraction'
import { catalogWithImages, paddedPng } from './plugin-catalog-image.test-fixtures'

describe('extractCatalogImages per-kind and metadata validation caching', () => {
  it('re-validates cached blobs per kind and dimensions without re-reading', async () => {
    const coverBytes = paddedPng(800, 500, 0, 80)
    const sha256 = sha256Hex(coverBytes)
    const marketplace = catalogWithImages([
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
    const coverBytes = paddedPng(800, 500, 0, 80)
    const sha256 = sha256Hex(coverBytes)
    const marketplace = catalogWithImages([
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
    const coverBytes = paddedPng(800, 500, 0, 80)
    const sha256 = sha256Hex(coverBytes)
    const marketplace = catalogWithImages([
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
