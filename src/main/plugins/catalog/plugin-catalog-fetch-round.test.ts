import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PluginImageCache, sha256Hex } from '../media/plugin-image-cache'
import { gitBlobSha1, reuseCachedCatalogBlobs } from './plugin-catalog-cached-blobs'
import { selectCatalogFetchRound } from './plugin-catalog-fetch-round'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const D = 'd'.repeat(40)

/** Minimal valid 128x128 PNG header so PluginImageCache accepts it without an image encoder. */
function makePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  const chunk = (type: string, data: Buffer): Buffer => {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(data.byteLength, 0)
    header.write(type, 4, 4, 'ascii')
    return Buffer.concat([header, data, Buffer.alloc(4)])
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IEND', Buffer.alloc(0))
  ])
}

describe('reuseCachedCatalogBlobs', () => {
  it('reuses cached bytes only when their Git blob SHA-1 matches the commit tree entry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-cached-blobs-'))
    try {
      const cache = new PluginImageCache(dir)
      const png = makePng(128, 128)
      const digest = sha256Hex(png)
      expect(await cache.put(png)).toBe(digest)

      const files = new Map()
      const listed = new Map()
      const local = new Set<string>()
      const reusedImages = new Set<Buffer>()
      const { remaining } = await reuseCachedCatalogBlobs({
        pending: new Map([
          ['assets/real.png', 1024],
          ['assets/spoofed.png', 1024]
        ]),
        objects: new Map([
          ['assets/real.png', gitBlobSha1(png)],
          ['assets/spoofed.png', A]
        ]),
        local,
        files,
        listed,
        expectedHashes: new Map([
          ['assets/real.png', digest],
          ['assets/spoofed.png', digest]
        ]),
        imageCache: cache,
        reusedImages,
        maxRetainedBytes: 1024 * 1024,
        maxRoundBytes: 1024 * 1024
      })

      expect(files.get('assets/real.png')?.bytes).toEqual(png)
      expect(files.has('assets/spoofed.png')).toBe(false)
      expect([...remaining.keys()]).toEqual(['assets/spoofed.png'])
      expect(reusedImages.size).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reads a warm image once and shares one buffer across all of its alias paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-cached-blobs-'))
    try {
      const cache = new PluginImageCache(dir)
      const png = makePng(128, 128)
      const digest = sha256Hex(png)
      expect(await cache.put(png)).toBe(digest)
      let cacheReads = 0
      const get = cache.get.bind(cache)
      cache.get = (sha256) => {
        cacheReads++
        return get(sha256)
      }
      // Why past one lookup batch: aliases in later batches must reuse the same read too.
      const paths = Array.from({ length: 40 }, (_, index) => `assets/alias-${index}.png`)
      const files = new Map<string, { size: number; bytes: Buffer | null } | null>()
      const reusedImages = new Set<Buffer>()
      const { remaining } = await reuseCachedCatalogBlobs({
        pending: new Map(paths.map((path) => [path, 1024])),
        objects: new Map(paths.map((path) => [path, gitBlobSha1(png)])),
        local: new Set<string>(),
        files,
        listed: new Map(),
        expectedHashes: new Map(paths.map((path) => [path, digest])),
        imageCache: cache,
        reusedImages,
        maxRetainedBytes: 1024 * 1024,
        maxRoundBytes: 1024 * 1024
      })

      expect(cacheReads).toBe(1)
      expect(remaining.size).toBe(0)
      expect(reusedImages.size).toBe(1)
      const [shared] = reusedImages
      for (const path of paths) {
        expect(files.get(path)?.bytes).toBe(shared)
      }
      expect(shared).toEqual(png)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('selectCatalogFetchRound', () => {
  it('fetches new blobs in request order up to the cap and leaves the rest waiting', () => {
    const requests = new Map([
      ['assets/one.png', 100],
      ['assets/gone.png', 200],
      ['assets/loaded.png', 250],
      ['assets/two.png', 300],
      ['assets/three.png', 400],
      ['assets/also-gone.png', 500]
    ])
    const objects = new Map([
      ['assets/one.png', A],
      ['assets/loaded.png', D],
      ['assets/two.png', B],
      ['assets/three.png', C]
    ])

    const round = selectCatalogFetchRound(requests, objects, new Set(['assets/loaded.png']), 2)

    expect(round.objects).toEqual([A, B])
    expect(round.waiting).toEqual([{ path: 'assets/three.png', object: C, maxBytes: 400 }])
    expect([...round.ready]).toEqual([
      ['assets/one.png', 100],
      ['assets/gone.png', 200],
      ['assets/loaded.png', 250],
      ['assets/two.png', 300],
      ['assets/also-gone.png', 500]
    ])
  })

  it('counts a blob shared by several paths once', () => {
    const requests = new Map([
      ['assets/icon.png', 100],
      ['assets/icon-copy.png', 100],
      ['assets/cover.png', 200]
    ])
    const objects = new Map([
      ['assets/icon.png', A],
      ['assets/icon-copy.png', A],
      ['assets/cover.png', B]
    ])

    const round = selectCatalogFetchRound(requests, objects, new Set(), 1)

    expect(round.objects).toEqual([A])
    expect(round.waiting).toEqual([{ path: 'assets/cover.png', object: B, maxBytes: 200 }])
    expect([...round.ready.keys()]).toEqual(['assets/icon.png', 'assets/icon-copy.png'])
  })
})
