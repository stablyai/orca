import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginImageCache, sha256Hex } from '../media/plugin-image-cache'
import { catalogsWithoutSingleImages } from './plugin-catalog-read-state'
import {
  CatalogImageLoader,
  type CatalogCommitReader,
  type CatalogImageSlot
} from './plugin-catalog-image-on-demand'

const CATALOG_URL = 'https://git.example.com/acme/catalog.git'
const COMMIT = 'c'.repeat(40)

function png(width: number, height: number, seed: number): Buffer {
  const bytes = Buffer.alloc(80)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes.write('IDAT', 37, 'ascii')
  bytes.writeUInt32BE(seed, 64)
  return bytes
}

function coverSlot(path: string, bytes: Buffer): CatalogImageSlot {
  return {
    kind: 'cover',
    image: { path, alt: path, sha256: sha256Hex(bytes), width: 800, height: 500 }
  }
}

describe('CatalogImageLoader', () => {
  const dirs: string[] = []
  afterEach(async () => {
    catalogsWithoutSingleImages.clear()
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('reads images asked for during a read in one next read, then serves them from the cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-catalog-image-on-demand-'))
    dirs.push(dir)
    const cache = new PluginImageCache(dir)
    const files = new Map([
      ['a.png', png(800, 500, 1)],
      ['b.png', png(800, 500, 2)],
      ['c.png', png(800, 500, 3)]
    ])
    const read = vi.fn<CatalogCommitReader>(
      async (_url, _commit, limits) => new Map([...limits.keys()].map((p) => [p, files.get(p)!]))
    )
    const loader = new CatalogImageLoader(cache, read)
    const [a, b, c] = ['a.png', 'b.png', 'c.png'].map((p) => coverSlot(p, files.get(p)!))

    const loads = [a!, b!, c!, b!].map((slot) => loader.load(CATALOG_URL, COMMIT, slot))
    const images = await Promise.all(loads)

    expect(read).toHaveBeenCalledTimes(2)
    expect([...read.mock.calls[0]![2].keys()]).toEqual(['a.png'])
    expect([...read.mock.calls[1]![2].keys()]).toEqual(['b.png', 'c.png'])
    expect(images.map((image) => image?.mimeType)).toEqual([
      'image/png',
      'image/png',
      'image/png',
      'image/png'
    ])
    expect((await cache.get(c!.image.sha256))?.bytes).toEqual(files.get('c.png'))
  })

  it('remembers bytes that do not match, and retries a failed read only after a pause', async () => {
    const real = png(800, 500, 1)
    const slot = coverSlot('a.png', real)
    const wrong = vi.fn<CatalogCommitReader>(async () => new Map([['a.png', png(800, 500, 9)]]))
    const mismatched = new CatalogImageLoader(null, wrong)
    expect(await mismatched.load(CATALOG_URL, COMMIT, slot)).toBeNull()
    expect(await mismatched.load(CATALOG_URL, COMMIT, slot)).toBeNull()
    expect(wrong).toHaveBeenCalledTimes(1)

    const flaky = vi
      .fn<CatalogCommitReader>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Map([['a.png', real]]))
    const retrying = new CatalogImageLoader(null, flaky)
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    expect(await retrying.load(CATALOG_URL, COMMIT, slot)).toBeNull()
    expect(await retrying.load(CATALOG_URL, COMMIT, slot)).toBeNull()
    expect(flaky).toHaveBeenCalledTimes(1)
    now.mockReturnValue(1_030_000)
    expect((await retrying.load(CATALOG_URL, COMMIT, slot))?.bytes).toEqual(real)
    expect(flaky).toHaveBeenCalledTimes(2)
    now.mockRestore()
  })

  it('stops reading a catalog that cannot serve single images, also for images queued meanwhile', async () => {
    const [a, b] = [png(800, 500, 1), png(800, 500, 2)]
    const refusing = vi.fn<CatalogCommitReader>(async () => null)
    const loader = new CatalogImageLoader(null, refusing)
    const first = loader.load(CATALOG_URL, COMMIT, coverSlot('a.png', a))
    const queued = loader.load(CATALOG_URL, COMMIT, coverSlot('b.png', b))
    expect(await Promise.all([first, queued])).toEqual([null, null])
    expect(await loader.load(CATALOG_URL, COMMIT, coverSlot('c.png', png(800, 500, 3)))).toBeNull()
    expect(refusing).toHaveBeenCalledTimes(1)
    expect(catalogsWithoutSingleImages.has(CATALOG_URL)).toBe(true)
    // Why across commits: such a host keeps refusing, or keeps sending the whole catalog.
    expect(await loader.load(CATALOG_URL, 'd'.repeat(40), coverSlot('a.png', a))).toBeNull()
    expect(refusing).toHaveBeenCalledTimes(1)
  })

  it('keeps misses only for the listed commit and listed catalogs, and the pause across commits', async () => {
    const real = png(800, 500, 1)
    const slot = coverSlot('a.png', real)
    const absent = vi.fn<CatalogCommitReader>(async () => new Map([['a.png', null]]))
    const loader = new CatalogImageLoader(null, absent)
    const listed = (url: string, commit: string) => ({
      source: { id: url, source: { kind: 'git' as const, url, ref: 'main' }, addedAt: 0 },
      snapshot: {
        schemaVersion: 2 as const,
        sourceId: url,
        source: { kind: 'git' as const, url, ref: 'main' },
        marketplaceCommit: commit,
        fetchedAt: 0,
        marketplace: {
          name: 'Catalog',
          owner: 'acme',
          plugins: [
            {
              id: 'acme.tool',
              categories: [],
              source: { kind: 'git' as const, url, ref: 'main' },
              releases: [
                {
                  version: '1.0.0',
                  commit: COMMIT,
                  contentHash: 'b'.repeat(64),
                  execution: 'data' as const,
                  minimumOrca: '1.0.0',
                  images: { cover: slot.image }
                }
              ]
            }
          ]
        }
      }
    })
    const other = 'https://git.example.com/acme/other.git'
    const load = (...catalogs: ReturnType<typeof listed>[]) =>
      loader.loadListed(catalogs, slot.image.sha256)

    await load(listed(CATALOG_URL, COMMIT))
    await load(listed(CATALOG_URL, COMMIT))
    expect(absent).toHaveBeenCalledTimes(1)
    await load(listed(CATALOG_URL, 'd'.repeat(40)))
    await load(listed(CATALOG_URL, COMMIT))
    expect(absent).toHaveBeenCalledTimes(3)
    await load(listed(other, COMMIT))
    await load(listed(CATALOG_URL, COMMIT))
    expect(absent).toHaveBeenCalledTimes(5)

    const offline = vi.fn<CatalogCommitReader>().mockRejectedValue(new Error('offline'))
    const paused = new CatalogImageLoader(null, offline)
    expect(await paused.load(CATALOG_URL, COMMIT, slot)).toBeNull()
    expect(await paused.load(CATALOG_URL, 'd'.repeat(40), slot)).toBeNull()
    expect(offline).toHaveBeenCalledTimes(1)
  })
})
