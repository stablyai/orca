import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PluginImageCache, sha256Hex } from '../media/plugin-image-cache'
import { gitBlobSha1 } from '../../git/objects/git-blob-sha1'
import { reuseCachedCatalogBlobs } from './plugin-catalog-cached-blobs'

const A = 'a'.repeat(40)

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
})
