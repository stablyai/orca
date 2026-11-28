import { expect, it } from 'vitest'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import { pngImageBytes } from '../media/plugin-image-test-fixture'
import { createCatalogBufferMemo } from './plugin-catalog-image-extraction'
import { fillMarketplaceImages } from './plugin-marketplace-fetch'

const CATALOG_URL = 'https://example.invalid/acme/catalog.git'

it('declares every monorepo plugin cover even past 64 MiB of artwork', async () => {
  const files = new Map<string, Buffer>()
  const plugins: PluginMarketplace['plugins'] = []
  // Why 70 one-MiB covers: past the 64 MiB that bounds refresh-time artwork reads elsewhere.
  for (let index = 0; index < 70; index++) {
    const prefix = `plugins/p${index}`
    files.set(
      `${prefix}/orca-plugin.json`,
      Buffer.from(JSON.stringify({ cover: { path: 'cover.png', alt: `Cover ${index}` } }))
    )
    files.set(`${prefix}/cover.png`, pngImageBytes(1600, 1000, 1024 * 1024, index))
    plugins.push({
      id: `acme.p${index}`,
      categories: ['language-packs'],
      source: { kind: 'git', url: CATALOG_URL, ref: 'main', path: prefix },
      releases: [
        {
          version: '1.0.0',
          minimumOrca: '1.4.0',
          execution: 'data',
          commit: 'a'.repeat(40),
          contentHash: 'b'.repeat(64),
          types: ['interface-language']
        }
      ]
    })
  }
  const readBlob = async (path: string, maxBytes: number): Promise<Buffer | null> => {
    const bytes = files.get(path)
    return bytes && bytes.byteLength <= maxBytes ? bytes : null
  }

  const filled = await fillMarketplaceImages(
    { name: 'Acme', owner: 'acme', plugins },
    CATALOG_URL,
    readBlob,
    createCatalogBufferMemo()
  )

  const covers = filled.plugins.map((plugin) => plugin.releases?.[0]?.images?.cover?.path)
  expect(covers).toEqual(plugins.map((plugin) => `${plugin.source.path}/cover.png`))
})
