import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type {
  PluginMarketplace,
  PluginMarketplaceGitSource
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { PluginImageCache, sha256Hex } from '../media/plugin-image-cache'
import {
  catalogEntryFixture,
  catalogImageFixture,
  pngImageBytes
} from './plugin-catalog-image.test-fixture'
import { pruneMarketplaceImageCache } from './plugin-marketplace-provenance'
import {
  marketplaceSourceId,
  PluginMarketplaceStore,
  type PluginMarketplaceRegisteredSource
} from './plugin-marketplace-store'
import { PluginMarketplaceService } from './plugin-marketplace-service'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const source = (name: string): PluginMarketplaceGitSource => ({
  kind: 'git',
  url: `https://example.invalid/acme/${name}.git`,
  ref: 'main'
})

function catalog(name: string, cover: Buffer): PluginMarketplace {
  return {
    name,
    owner: 'acme',
    plugins: [
      catalogEntryFixture(`acme.${name}`, source(name), {
        cover: catalogImageFixture('cover.png', cover)
      })
    ]
  }
}

it('keeps a team catalog’s artwork through prunes until its snapshot is reclaimed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-marketplace-prune-'))
  roots.push(root)
  // Why no grace window: the prune must judge just-cached artwork by its declarations alone.
  const cache = new PluginImageCache(join(root, 'images'), { minAgeMs: 0 })
  const covers = {
    member: pngImageBytes(1600, 1000, 256, 1),
    team: pngImageBytes(1600, 1000, 256, 2)
  }
  const orphan = pngImageBytes(1600, 1000, 256, 3)
  let capabilities: OrcaCloudCapabilities = {
    flags: {},
    refreshedAt: 1,
    teamPolicy: { orgIds: ['org_test'], internalCatalogs: [source('team')] }
  }
  const fetcher = async ({ source: { url } }: PluginMarketplaceRegisteredSource) => {
    const name = url.includes('team') ? 'team' : 'member'
    return { marketplaceCommit: 'c'.repeat(40), marketplace: catalog(name, covers[name]) }
  }
  const store = new PluginMarketplaceStore(root)
  const prune = vi.spyOn(cache, 'prune')
  const service = new PluginMarketplaceService({
    pluginsDataDir: root,
    store,
    fetcher,
    imageCache: cache,
    getTeamCapabilities: () => capabilities
  })
  const cached = async (bytes: Buffer) => (await cache.get(sha256Hex(bytes))) !== null
  const team = marketplaceSourceId(source('team'))
  await service.refreshSource(team)
  await service.addSource(source('member'))
  // Why settle first: each snapshot write prunes in the background, and the team refresh's prune
  // ran before the member catalog had a snapshot.
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(2))
  await Promise.allSettled(prune.mock.results.map(({ value }) => value))
  for (const bytes of [covers.member, covers.team, orphan]) {
    await cache.put(bytes)
  }

  // The team catalog is not registered, so only its snapshot keeps its cover.
  await pruneMarketplaceImageCache(store, cache)
  expect(await cached(orphan)).toBe(false)
  expect(await cached(covers.team)).toBe(true)
  expect(await cached(covers.member)).toBe(true)

  capabilities = { flags: {}, refreshedAt: 2, teamPolicy: { orgIds: ['org_test'] } }
  await service.reconcileManagedSources()
  await vi.waitFor(async () => expect(await cached(covers.team)).toBe(false))
  expect(await cached(covers.member)).toBe(true)
})
