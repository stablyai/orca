import { describe, expect, it } from 'vitest'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import { createCatalogBufferMemo, extractCatalogImages } from './plugin-catalog-image-extraction'
import { monorepoImageReferences } from './plugin-catalog-monorepo-images'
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
      (entry, read) => monorepoImageReferences(entry, CATALOG_URL, read, memo),
      memo
    )

    expect(
      marketplace.plugins.slice(8).map((plugin) => plugin.releases?.[0]?.images?.cover?.path)
    ).toEqual(['plugins/p0/cover.png', 'plugins/p1/cover.png', 'plugins/p2/cover.png'])
  })

  it("keeps a later plugin's small icon when earlier covers alone fill the budget", async () => {
    const files = new Map<string, Buffer>()
    const plugins: PluginMarketplace['plugins'] = []
    // Why 64 one-MiB covers: exactly the budget, so in covers-with-icons order the last icon starved.
    for (let index = 0; index < 64; index++) {
      const cover = pngImageBytes(1600, 1000, MIB, index)
      files.set(`p${index}/cover.png`, cover)
      plugins.push(
        catalogEntryFixture(
          `acme.p${index}`,
          { kind: 'git', url: 'https://example.invalid/acme/p.git', ref: 'main' },
          { cover: catalogImageFixture(`p${index}/cover.png`, cover) }
        )
      )
    }
    const icon = pngImageBytes(256, 256, 16 * 1024, 999)
    files.set('late/icon.png', icon)
    plugins.push(
      catalogEntryFixture(
        'acme.late',
        { kind: 'git', url: 'https://example.invalid/acme/late.git', ref: 'main' },
        { icon: catalogImageFixture('late/icon.png', icon) }
      )
    )

    const { marketplace } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      reader(files)
    )

    expect(marketplace.plugins.at(-1)?.releases?.[0]?.images?.icon?.path).toBe('late/icon.png')
    const covers = marketplace.plugins.filter((plugin) => plugin.releases?.[0]?.images?.cover)
    expect(covers).toHaveLength(63)
  })

  it('reads only the monorepo images that fit the budget while manifests name far more', async () => {
    // Why generated per read: the test itself must not hold the ~120 MiB a catalog names.
    const specs = new Map<string, { width: number; height: number; size: number; seed: number }>()
    const manifests = new Map<string, Buffer>()
    const plugins: PluginMarketplace['plugins'] = []
    for (let plugin = 0; plugin < 12; plugin++) {
      const prefix = `plugins/p${plugin}`
      const shots = Array.from({ length: 6 }, (_, index) => `shot-${index}.png`)
      specs.set(`${prefix}/icon.png`, { width: 256, height: 256, size: 16 * 1024, seed: plugin })
      specs.set(`${prefix}/cover.png`, { width: 1600, height: 1000, size: MIB, seed: plugin })
      shots.forEach((shot, index) =>
        specs.set(`${prefix}/${shot}`, {
          width: 1600,
          height: 1000,
          size: 1.5 * MIB,
          seed: plugin * 6 + index
        })
      )
      manifests.set(
        `${prefix}/orca-plugin.json`,
        Buffer.from(
          JSON.stringify({
            icon: 'icon.png',
            cover: { path: 'cover.png', alt: 'Cover' },
            screenshots: shots.map((path) => ({ path, alt: 'Screenshot' }))
          })
        )
      )
      plugins.push(
        catalogEntryFixture(`acme.p${plugin}`, {
          kind: 'git',
          url: CATALOG_URL,
          ref: 'main',
          path: prefix
        })
      )
    }
    const handedOut = new Map<string, number>()
    const read = async (path: string, maxBytes: number): Promise<Buffer | null> => {
      const manifest = manifests.get(path)
      if (manifest) {
        return manifest
      }
      const spec = specs.get(path)
      if (!spec || spec.size > maxBytes) {
        return null
      }
      handedOut.set(path, (handedOut.get(path) ?? 0) + 1)
      return pngImageBytes(spec.width, spec.height, spec.size, spec.seed)
    }
    const memo = createCatalogBufferMemo()

    const references = await monorepoImageReferences(plugins[0], CATALOG_URL, read, memo)
    // Discovery reads only the manifest and names eight images without reading any of them.
    expect(references?.map(({ kind }) => kind)).toEqual([
      'icon',
      'cover',
      ...Array.from({ length: 6 }, () => 'screenshot')
    ])
    expect(handedOut.size).toBe(0)
    const { marketplace, images } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      read,
      (entry, readBlob) => monorepoImageReferences(entry, CATALOG_URL, readBlob, memo),
      memo
    )

    expect(images.reduce((total, bytes) => total + bytes.byteLength, 0)).toBeLessThanOrEqual(
      64 * MIB
    )
    const kept = new Set(
      marketplace.plugins.flatMap((plugin) => {
        const declared = plugin.releases?.[0]?.images
        return [declared?.icon, declared?.cover, ...(declared?.screenshots ?? [])].flatMap(
          (image) => (image ? [image.path] : [])
        )
      })
    )
    expect(kept.size).toBe(images.length)
    // Every image read is one that is kept, read once: nothing past the budget is downloaded.
    expect([...handedOut.keys()].sort()).toEqual([...kept].sort())
    expect([...handedOut.values()].every((count) => count === 1)).toBe(true)
    // Icons and covers come first, so every plugin keeps both while screenshots run out.
    expect(
      marketplace.plugins.every(
        (plugin) => plugin.releases?.[0]?.images?.icon && plugin.releases[0].images.cover
      )
    ).toBe(true)
    expect(kept.size).toBeLessThan(12 * 8)
  })

  it('keeps an icon two listings share even when the budget left is smaller than it', async () => {
    const files = new Map<string, Buffer>()
    const plugins: PluginMarketplace['plugins'] = []
    // Why 255 icons of 256 KiB: they leave 256 KiB, so the shared 200 KiB icon fits once and the
    // second listing finds only 56 KiB left.
    for (let index = 0; index < 255; index++) {
      const icon = pngImageBytes(256, 256, 256 * 1024, index)
      files.set(`p${index}/icon.png`, icon)
      plugins.push(
        catalogEntryFixture(
          `acme.p${index}`,
          { kind: 'git', url: 'https://example.invalid/acme/p.git', ref: 'main' },
          { icon: catalogImageFixture(`p${index}/icon.png`, icon) }
        )
      )
    }
    files.set('plugins/shared/orca-plugin.json', Buffer.from(JSON.stringify({ icon: 'icon.png' })))
    files.set('plugins/shared/icon.png', pngImageBytes(256, 256, 200 * 1024, 999))
    for (const id of ['acme.stable', 'acme.preview']) {
      plugins.push(
        catalogEntryFixture(id, {
          kind: 'git',
          url: CATALOG_URL,
          ref: 'main',
          path: 'plugins/shared'
        })
      )
    }
    const memo = createCatalogBufferMemo()

    const { marketplace, images } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      reader(files),
      (entry, read) => monorepoImageReferences(entry, CATALOG_URL, read, memo),
      memo
    )

    expect(
      marketplace.plugins.slice(255).map((plugin) => plugin.releases?.[0]?.images?.icon?.path)
    ).toEqual(['plugins/shared/icon.png', 'plugins/shared/icon.png'])
    // The shared icon is kept once and spends the budget once.
    expect(images).toHaveLength(256)
  })

  it("judges the same bytes by each listing's own kind", async () => {
    // A square 1600 px PNG of 300 KiB is too large for an icon but a valid cover; a 256 px icon
    // is too small for a cover.
    const art = pngImageBytes(1600, 1600, 300 * 1024, 1)
    const icon = pngImageBytes(256, 256, 16 * 1024, 2)
    const files = new Map([
      ['a/art.png', art],
      ['b/icon.png', icon],
      ['b/cover.png', icon]
    ])
    const source = { kind: 'git' as const, url: 'https://example.invalid/acme/p.git', ref: 'main' }
    const plugins = [
      catalogEntryFixture('acme.a', source, {
        icon: catalogImageFixture('a/art.png', art),
        cover: catalogImageFixture('a/art.png', art)
      }),
      catalogEntryFixture('acme.b', source, {
        icon: catalogImageFixture('b/icon.png', icon),
        cover: catalogImageFixture('b/cover.png', icon)
      })
    ]

    const { marketplace } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      reader(files)
    )

    const [a, b] = marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images)
    expect(a?.icon).toBeUndefined()
    expect(a?.cover?.path).toBe('a/art.png')
    expect(b?.icon?.path).toBe('b/icon.png')
    expect(b?.cover).toBeUndefined()
  })

  it.each([
    ['valid, stale, valid', [true, false, true]],
    ['stale, valid', [false, true]]
  ])(
    'keeps each declaration of the same icon that states its size correctly (%s)',
    async (_order, valid) => {
      const icon = pngImageBytes(256, 256, 16 * 1024, 1)
      const files = new Map([['shared/icon.png', icon]])
      const source = { kind: 'git' as const, url: 'https://example.invalid/p.git', ref: 'main' }
      const plugins = valid.map((isValid, index) => {
        const declared = catalogImageFixture('shared/icon.png', icon)
        return catalogEntryFixture(`acme.p${index}`, source, {
          icon: isValid ? declared : { ...declared, width: 512, height: 512 }
        })
      })

      const { marketplace } = await extractCatalogImages(
        { name: 'Acme', owner: 'acme', plugins },
        reader(files)
      )

      expect(
        marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images?.icon !== undefined)
      ).toEqual(valid)
    }
  )

  it('reads a path again when an earlier declaration only reused bytes by hash', async () => {
    const first = pngImageBytes(256, 256, 16 * 1024, 1)
    const second = pngImageBytes(256, 256, 16 * 1024, 2)
    const manifest = Buffer.from(JSON.stringify({ icon: 'icon.png' }))
    const files = new Map([
      ['plugins/a/icon.png', first],
      ['plugins/b/icon.png', second],
      ['plugins/a/orca-plugin.json', manifest],
      ['plugins/b/orca-plugin.json', manifest]
    ])
    const source = { kind: 'git' as const, url: 'https://example.invalid/p.git', ref: 'main' }
    const monorepo = (path: string) => ({
      kind: 'git' as const,
      url: CATALOG_URL,
      ref: 'main',
      path
    })
    const plugins = [
      catalogEntryFixture('acme.a', source, {
        icon: catalogImageFixture('plugins/a/icon.png', first)
      }),
      // A stale declaration names b with a's bytes; it is kept by hash without reading b.
      catalogEntryFixture('acme.stale', source, {
        icon: catalogImageFixture('plugins/b/icon.png', first)
      }),
      catalogEntryFixture('acme.discovered-a', monorepo('plugins/a')),
      catalogEntryFixture('acme.discovered-b', monorepo('plugins/b'))
    ]
    const memo = createCatalogBufferMemo()

    const { marketplace } = await extractCatalogImages(
      { name: 'Acme', owner: 'acme', plugins },
      reader(files),
      (entry, read) => monorepoImageReferences(entry, CATALOG_URL, read, memo),
      memo
    )

    const icons = marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images?.icon?.sha256)
    const { sha256: firstSha } = catalogImageFixture('plugins/a/icon.png', first)
    const { sha256: secondSha } = catalogImageFixture('plugins/b/icon.png', second)
    expect(icons).toEqual([firstSha, firstSha, firstSha, secondSha])
  })
})
