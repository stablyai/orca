import { describe, expect, it } from 'vitest'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import { createCatalogBufferMemo, extractCatalogImages } from './plugin-catalog-image-extraction'
import { fillMonorepoReleaseImages } from './plugin-catalog-monorepo-images'
import {
  catalogEntryFixture,
  catalogImageFixture,
  pngImageBytes
} from './plugin-catalog-image.test-fixture'

const MIB = 1024 * 1024
const CATALOG_URL = 'https://example.invalid/acme/catalog.git'

function reader(files: Map<string, Buffer>) {
  return async (path: string, maxBytes: number): Promise<Buffer | null> => {
    const bytes = files.get(path)
    return bytes && bytes.byteLength <= maxBytes ? bytes : null
  }
}

describe('extractCatalogImages', () => {
  it('keeps every icon and cover when screenshots overflow the catalog budget', async () => {
    const files = new Map<string, Buffer>()
    const plugins: PluginMarketplace['plugins'] = []
    // Why these sizes: 40 plugins of 1.5 MiB screenshots overflow the 64 MiB budget, while all
    // icons and covers together take about 10.6 MiB. In catalog order the last plugins lost both.
    for (let index = 0; index < 40; index++) {
      const icon = pngImageBytes(256, 256, 16 * 1024, index)
      const cover = pngImageBytes(1600, 1000, 256 * 1024, index)
      const shot = pngImageBytes(1600, 1000, 1.5 * MIB, index)
      files.set(`p${index}/icon.png`, icon)
      files.set(`p${index}/cover.png`, cover)
      files.set(`p${index}/shot.png`, shot)
      plugins.push(
        catalogEntryFixture(
          `acme.p${index}`,
          { kind: 'git', url: 'https://example.invalid/acme/p.git', ref: 'main' },
          {
            icon: catalogImageFixture(`p${index}/icon.png`, icon),
            cover: catalogImageFixture(`p${index}/cover.png`, cover),
            screenshots: [catalogImageFixture(`p${index}/shot.png`, shot)]
          }
        )
      )
    }

    const { marketplace, images } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      reader(files)
    )

    const kept = marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images)
    expect(kept.every((release) => release?.icon && release.cover)).toBe(true)
    // What the screenshots get is what icons and covers left; earlier plugins keep theirs.
    const remaining = 64 * MIB - 40 * (16 + 256) * 1024
    const shots = Math.floor(remaining / (1.5 * MIB))
    expect(kept.map((release) => release?.screenshots?.length ?? 0)).toEqual(
      Array.from({ length: 40 }, (_, index) => (index < shots ? 1 : 0))
    )
    expect(images).toHaveLength(80 + shots)
  })

  it('declares later monorepo plugin covers even after earlier screenshots fill the budget', async () => {
    const files = new Map<string, Buffer>()
    const plugins: PluginMarketplace['plugins'] = []
    // Why 8 gallery plugins of six 1.5 MiB screenshots: 72 MiB, past the 64 MiB budget before
    // the monorepo plugins come up in catalog order.
    for (let plugin = 0; plugin < 8; plugin++) {
      const screenshots: ReturnType<typeof catalogImageFixture>[] = []
      for (let index = 0; index < 6; index++) {
        const shot = pngImageBytes(1600, 1000, 1.5 * MIB, plugin * 6 + index)
        files.set(`gallery/${plugin}/shot-${index}.png`, shot)
        screenshots.push(catalogImageFixture(`gallery/${plugin}/shot-${index}.png`, shot))
      }
      plugins.push(
        catalogEntryFixture(
          `acme.gallery${plugin}`,
          { kind: 'git', url: 'https://example.invalid/acme/gallery.git', ref: 'main' },
          { screenshots }
        )
      )
    }
    for (let index = 0; index < 3; index++) {
      const prefix = `plugins/p${index}`
      files.set(
        `${prefix}/orca-plugin.json`,
        Buffer.from(JSON.stringify({ cover: { path: 'cover.png', alt: `Cover ${index}` } }))
      )
      files.set(`${prefix}/cover.png`, pngImageBytes(1600, 1000, MIB, 100 + index))
      plugins.push(
        catalogEntryFixture(`acme.p${index}`, {
          kind: 'git',
          url: CATALOG_URL,
          ref: 'main',
          path: prefix
        })
      )
    }
    const memo = createCatalogBufferMemo()

    const { marketplace } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      reader(files),
      (entry, read) => fillMonorepoReleaseImages(entry, CATALOG_URL, read, memo),
      memo
    )

    expect(
      marketplace.plugins.slice(8).map((plugin) => plugin.releases?.[0]?.images?.cover?.path)
    ).toEqual(['plugins/p0/cover.png', 'plugins/p1/cover.png', 'plugins/p2/cover.png'])
  })
})
