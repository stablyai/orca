import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '../media/plugin-image-cache'
import type { CheckedPluginImage } from '../media/plugin-image-read'
import {
  PLUGIN_GIT_DOWNLOAD_TOO_LARGE,
  readPluginGitCommit
} from '../installation/plugin-git-repository'
import type { PluginGitObjectFetcher } from '../installation/plugin-git-tree'
import type * as GitRepository from '../installation/plugin-git-repository'
import type * as FetchRound from './plugin-catalog-fetch-round'
import type { CatalogFile } from './plugin-catalog-fetch-round'
import {
  catalogLoadsImagesOnDemand,
  catalogsWithoutSingleImages
} from './plugin-catalog-read-state'
import { CatalogImageLoader, type CatalogImageSlot } from './plugin-catalog-image-on-demand'

vi.mock('../installation/plugin-git-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GitRepository>()),
  readPluginGitCommit: vi.fn()
}))

const COVER = Buffer.alloc(80)
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(COVER, 0)
COVER.writeUInt32BE(13, 8)
COVER.write('IHDR', 12, 'ascii')
COVER.writeUInt32BE(800, 16)
COVER.writeUInt32BE(500, 20)
COVER.write('IDAT', 37, 'ascii')
const OBJECT = 'b'.repeat(40)

vi.mock('./plugin-catalog-fetch-round', async (importOriginal) => ({
  ...(await importOriginal<typeof FetchRound>()),
  pluginGitFetchesBlobsOnDemand: vi.fn(async () => true),
  listCatalogObjects: vi.fn(async () => new Map([['a.png', OBJECT]])),
  listCatalogBlobs: vi.fn(async () => new Map([['a.png', { object: OBJECT, size: 80 }]])),
  readCatalogRound: vi.fn(
    async (_repo: string, _reads: unknown, files: Map<string, CatalogFile>) => {
      files.set('a.png', { size: 80, bytes: COVER })
    }
  )
}))

const CATALOG_URL = 'https://git.example.com/acme/catalog.git'
const COMMIT = 'c'.repeat(40)
const SLOT: CatalogImageSlot = {
  kind: 'cover',
  image: { path: 'a.png', alt: 'a', sha256: sha256Hex(COVER), width: 800, height: 500 }
}

/** Loads the cover twice, past the retry pause, with no cache so the second load must read again. */
async function loadTwice(): Promise<(CheckedPluginImage | null)[]> {
  const loader = new CatalogImageLoader(null)
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  const first = await loader.load(CATALOG_URL, COMMIT, SLOT)
  now.mockReturnValue(1_031_000)
  const second = await loader.load(CATALOG_URL, COMMIT, SLOT)
  now.mockRestore()
  return [first, second]
}

describe('on-demand catalog reads from a host sending every blob', () => {
  beforeEach(() => {
    catalogsWithoutSingleImages.clear()
  })
  afterEach(() => {
    vi.mocked(readPluginGitCommit).mockReset()
  })

  it('reads a catalog whose blobs arrived unrequested once, then lets refreshes restore it', async () => {
    const fetcher: PluginGitObjectFetcher = {
      fetchObjects: vi.fn(async (objects: readonly string[]) => objects.length),
      fetchBlobsUpTo: vi.fn()
    }
    vi.mocked(readPluginGitCommit).mockImplementation(async (_input, read) => ({
      commit: COMMIT,
      value: await read('/repo', COMMIT, fetcher)
    }))

    expect(await loadTwice()).toEqual([null, null])
    expect(readPluginGitCommit).toHaveBeenCalledTimes(1)
    expect(catalogLoadsImagesOnDemand(CATALOG_URL, COMMIT)).toBe(false)
  })

  it('reads a catalog whose download overran the cap once', async () => {
    vi.mocked(readPluginGitCommit).mockRejectedValue(new Error(PLUGIN_GIT_DOWNLOAD_TOO_LARGE))

    expect(await loadTwice()).toEqual([null, null])
    expect(readPluginGitCommit).toHaveBeenCalledTimes(1)
    expect(catalogLoadsImagesOnDemand(CATALOG_URL, COMMIT)).toBe(false)
  })

  it('still reads again for an image a filtered host served', async () => {
    const fetcher: PluginGitObjectFetcher = {
      fetchObjects: vi.fn(async () => 0),
      fetchBlobsUpTo: vi.fn()
    }
    vi.mocked(readPluginGitCommit).mockImplementation(async (_input, read) => ({
      commit: COMMIT,
      value: await read('/repo', COMMIT, fetcher)
    }))

    const loads = await loadTwice()

    expect(loads.map((image) => image?.mimeType)).toEqual(['image/png', 'image/png'])
    expect(readPluginGitCommit).toHaveBeenCalledTimes(2)
  })
})
