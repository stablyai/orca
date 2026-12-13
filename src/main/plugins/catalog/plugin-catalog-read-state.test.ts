import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginImageCache } from '../media/plugin-image-cache'
import { catalogReads, catalogsWithoutSingleImages } from './plugin-catalog-read-state'
import { pruneMarketplaceImageCache } from './plugin-marketplace-provenance'
import { PluginMarketplaceStore } from './plugin-marketplace-store'

const KEPT = 'https://git.example.com/acme/kept.git'
const REMOVED = 'https://git.example.com/acme/removed.git'
let dir: string | undefined

afterEach(async () => {
  catalogReads.clear()
  catalogsWithoutSingleImages.clear()
  await rm(dir ?? '', { recursive: true, force: true })
})

it('forgets how removed catalogs were read when the image cache is pruned', async () => {
  for (const url of [KEPT, REMOVED]) {
    catalogReads.set(url, { commit: 'a'.repeat(40), blobless: true })
    catalogsWithoutSingleImages.add(url)
  }
  dir = await mkdtemp(join(tmpdir(), 'orca-catalog-read-state-'))
  const store = new PluginMarketplaceStore(join(dir, 'plugins'))
  vi.spyOn(store, 'listSources').mockResolvedValue([
    { id: '0'.repeat(32), source: { kind: 'git', url: KEPT, ref: 'main' }, addedAt: 0 }
  ])

  await pruneMarketplaceImageCache(store, new PluginImageCache(join(dir, 'images')))

  expect([...catalogReads.keys()]).toEqual([KEPT])
  expect([...catalogsWithoutSingleImages]).toEqual([KEPT])
})
