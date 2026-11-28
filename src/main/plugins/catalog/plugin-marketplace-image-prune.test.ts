import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import { PluginImageCache, sha256Hex } from '../media/plugin-image-cache'
import { catalogImageFixture, pngImageBytes } from '../media/plugin-image-test-fixture'
import type { PluginMarketplaceRegisteredSource } from './plugin-marketplace-store'
import { PluginMarketplaceService } from './plugin-marketplace-service'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function catalog(name: string, cover: Buffer): PluginMarketplace {
  return {
    name,
    owner: 'acme',
    plugins: [
      {
        id: `acme.${name}`,
        categories: ['language-packs'],
        source: { kind: 'git', url: `https://example.invalid/acme/${name}.git`, ref: 'main' },
        releases: [
          {
            version: '1.0.0',
            minimumOrca: '1.4.0',
            execution: 'data',
            commit: 'a'.repeat(40),
            contentHash: 'b'.repeat(64),
            types: ['interface-language'],
            images: { cover: catalogImageFixture('cover.png', cover) }
          }
        ]
      }
    ]
  }
}

it('prunes cached artwork no snapshot declares after a refresh and after a removal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-marketplace-prune-'))
  roots.push(root)
  // Why no grace window: the prune must judge just-cached artwork by its declarations alone.
  const cache = new PluginImageCache(join(root, 'images'), { minAgeMs: 0 })
  const covers = {
    alpha: pngImageBytes(1600, 1000, 256, 1),
    beta: pngImageBytes(1600, 1000, 256, 2)
  }
  const orphan = pngImageBytes(1600, 1000, 256, 3)
  const fetcher = async (source: PluginMarketplaceRegisteredSource) => {
    const name = source.source.url.includes('alpha') ? 'alpha' : 'beta'
    return { marketplaceCommit: 'c'.repeat(40), marketplace: catalog(name, covers[name]) }
  }
  const service = new PluginMarketplaceService({ pluginsDataDir: root, fetcher, imageCache: cache })
  const alpha = await service.addSource({
    kind: 'git',
    url: 'https://example.invalid/acme/alpha.git',
    ref: 'main'
  })
  const beta = await service.addSource({
    kind: 'git',
    url: 'https://example.invalid/acme/beta.git',
    ref: 'main'
  })
  const cached = async (bytes: Buffer) => (await cache.get(sha256Hex(bytes))) !== null
  for (const bytes of [covers.alpha, covers.beta, orphan]) {
    await cache.put(bytes)
  }

  await service.refreshSource(alpha.id)
  await vi.waitFor(async () => expect(await cached(orphan)).toBe(false))
  expect(await cached(covers.alpha)).toBe(true)
  expect(await cached(covers.beta)).toBe(true)

  expect(await service.removeSource(beta.id)).toBe(true)
  await vi.waitFor(async () => expect(await cached(covers.beta)).toBe(false))
  expect(await cached(covers.alpha)).toBe(true)
})
