import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isValidatedPluginListing,
  parsePluginCatalogAsync,
  parsePluginCatalogListingAsync,
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION,
  pluginCatalogSchema,
  withValidatedMarketplaceImages
} from '#shared/plugins/catalog/plugin-catalog'
import {
  parsePluginMarketplaceAsync,
  parsePluginMarketplaceListingAsync,
  PLUGIN_MARKETPLACE_ENTRY_LIMIT,
  PLUGIN_MARKETPLACE_FILENAME,
  pluginMarketplaceListingSchema,
  pluginMarketplaceSchema,
  type PluginMarketplaceEntry
} from '#shared/plugins/catalog/plugin-marketplace'
import {
  formatPluginSchemaIssues,
  PLUGIN_SCHEMA_ISSUE_LIMIT
} from '#shared/plugins/manifest/plugin-schema-issues'
import { sha256Hex } from '../media/plugin-image-cache'
import { parsePluginGitSingleRefCommit } from '../installation/plugin-git-ref-resolution'
import { createCatalogBufferMemo, extractCatalogImages } from './plugin-catalog-image-extraction'
import { fillMonorepoReleaseImages } from './plugin-catalog-monorepo-images'
import {
  parsePluginMarketplaceIndex,
  parsePluginMarketplaceIndexAsync
} from './plugin-marketplace-fetch'
import { PluginMarketplaceStore } from './plugin-marketplace-store'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function sampleV1Entry(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `acme.plugin-${index}`,
    source: {
      kind: 'git' as const,
      url: `https://github.com/acme/plugin-${index}.git`,
      ref: 'main'
    },
    description: `Plugin ${index}`,
    categories: ['themes'],
    ...overrides
  }
}

function sampleV2Entry(index: number, overrides: Record<string, unknown> = {}) {
  return {
    ...sampleV1Entry(index),
    releases: [
      {
        version: '1.0.0',
        commit: String(index % 10).repeat(40),
        contentHash: String((index + 1) % 10).repeat(64),
        execution: 'data' as const,
        minimumOrca: '1.0.0'
      }
    ],
    ...overrides
  }
}

function makePngBytes(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

it('parses ls-remote commits for branches, peeled tags, full refs, and rejects ambiguity', () => {
  const branchSha = 'a'.repeat(40)
  const tagObjectSha = 'b'.repeat(40)
  const peeledSha = 'c'.repeat(40)

  expect(parsePluginGitSingleRefCommit(`${branchSha}\trefs/heads/main\n`, 'main')).toBe(branchSha)
  expect(
    parsePluginGitSingleRefCommit(
      `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledSha}\trefs/tags/v1.0.0^{}\n`,
      'v1.0.0'
    )
  ).toBe(peeledSha)
  expect(
    parsePluginGitSingleRefCommit(
      `${tagObjectSha}\trefs/tags/v1.0.0\n${peeledSha}\trefs/tags/v1.0.0^{}\n`,
      'refs/tags/v1.0.0'
    )
  ).toBe(peeledSha)
  expect(
    parsePluginGitSingleRefCommit(`${branchSha}\trefs/heads/v1\n${peeledSha}\trefs/tags/v1\n`, 'v1')
  ).toBeNull()
  expect(parsePluginGitSingleRefCommit(`${branchSha}\tHEAD\n`, '')).toBe(branchSha)
})

describe('async plugin catalog and marketplace parsers', () => {
  it('matches sync v2 tolerant parsing output, trimming, BOM handling, and errors byte-for-byte', async () => {
    const rawCatalog = {
      $schema: 'https://example.com/catalog.schema.json',
      catalogVersion: PLUGIN_CATALOG_VERSION,
      name: 'Example Catalog',
      owner: 'acme',
      unknownTopLevel: true,
      plugins: [
        sampleV2Entry(0, { ownerId: 12345, categories: ['themes', 'themes', 'INVALID'] }),
        sampleV2Entry(0, { description: 'duplicate id should be skipped' }),
        { id: 'acme.broken', source: { kind: 'git', url: 'file:///etc/passwd', ref: 'main' } },
        sampleV2Entry(1, {
          releases: [
            { version: 'bad', commit: 'not-a-sha' },
            {
              version: '2.0.0',
              commit: 'a'.repeat(40),
              contentHash: 'b'.repeat(64),
              execution: 'data',
              minimumOrca: '1.0.0'
            }
          ]
        })
      ]
    }

    const syncParsed = pluginCatalogSchema.safeParse(rawCatalog)
    const asyncParsed = await parsePluginCatalogAsync(rawCatalog)
    expect(asyncParsed.success).toBe(true)
    expect(syncParsed.success).toBe(true)
    if (asyncParsed.success && syncParsed.success) {
      expect(JSON.stringify(asyncParsed.data)).toBe(JSON.stringify(syncParsed.data))
      expect(asyncParsed.data.plugins).toHaveLength(2)
      expect('ownerId' in asyncParsed.data.plugins[0]!).toBe(false)
    }

    const bomBytes = Buffer.from(`\uFEFF${JSON.stringify(rawCatalog)}`, 'utf8')
    const syncIndex = parsePluginMarketplaceIndex(PLUGIN_CATALOG_FILENAME, bomBytes)
    const asyncIndex = await parsePluginMarketplaceIndexAsync(PLUGIN_CATALOG_FILENAME, bomBytes)
    expect(JSON.stringify(asyncIndex)).toBe(JSON.stringify(syncIndex))
    expect(isValidatedPluginListing(asyncIndex)).toBe(true)

    // Trims to PLUGIN_MARKETPLACE_ENTRY_LIMIT identically.
    const overLimit = {
      catalogVersion: PLUGIN_CATALOG_VERSION,
      name: 'Large Catalog',
      owner: 'acme',
      plugins: Array.from({ length: PLUGIN_MARKETPLACE_ENTRY_LIMIT + 3 }, (_, i) =>
        sampleV2Entry(i)
      )
    }
    const asyncTrimmed = await parsePluginCatalogAsync(overLimit)
    const syncTrimmed = pluginCatalogSchema.safeParse(overLimit)
    expect(asyncTrimmed.success && syncTrimmed.success).toBe(true)
    if (asyncTrimmed.success && syncTrimmed.success) {
      expect(asyncTrimmed.data.plugins).toHaveLength(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
      expect(JSON.stringify(asyncTrimmed.data)).toBe(JSON.stringify(syncTrimmed.data))
    }

    // Future catalogVersion and malformed headers produce identical errors.
    const futureBytes = Buffer.from(
      JSON.stringify({
        catalogVersion: PLUGIN_CATALOG_VERSION + 1,
        name: 'X',
        owner: 'acme',
        plugins: []
      })
    )
    expect(() => parsePluginMarketplaceIndex(PLUGIN_CATALOG_FILENAME, futureBytes)).toThrow(
      `uses catalog format ${PLUGIN_CATALOG_VERSION + 1}`
    )
    await expect(
      parsePluginMarketplaceIndexAsync(PLUGIN_CATALOG_FILENAME, futureBytes)
    ).rejects.toThrow(`uses catalog format ${PLUGIN_CATALOG_VERSION + 1}`)

    const badHeaderBytes = Buffer.from(
      JSON.stringify({
        catalogVersion: PLUGIN_CATALOG_VERSION,
        name: '',
        owner: 'bad owner!',
        plugins: []
      })
    )
    let syncHeaderError = ''
    try {
      parsePluginMarketplaceIndex(PLUGIN_CATALOG_FILENAME, badHeaderBytes)
    } catch (error) {
      syncHeaderError = error instanceof Error ? error.message : String(error)
    }
    await expect(
      parsePluginMarketplaceIndexAsync(PLUGIN_CATALOG_FILENAME, badHeaderBytes)
    ).rejects.toThrow(syncHeaderError)
  })

  it('matches sync strict v1 and v2 listing schemas on output and all diagnostic parity edge cases', async () => {
    const validV1 = { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0), sampleV1Entry(1)] }
    const validV2 = { name: 'V2', owner: 'acme', plugins: [sampleV2Entry(0), sampleV2Entry(1)] }

    const [asyncV1, asyncV2] = await Promise.all([
      parsePluginMarketplaceAsync(validV1),
      parsePluginMarketplaceListingAsync(validV2)
    ])
    const syncV1 = pluginMarketplaceSchema.safeParse(validV1)
    const syncV2 = pluginMarketplaceListingSchema.safeParse(validV2)
    expect(asyncV1.success && syncV1.success && asyncV2.success && syncV2.success).toBe(true)
    if (asyncV1.success && syncV1.success) {
      expect(JSON.stringify(asyncV1.data)).toBe(JSON.stringify(syncV1.data))
    }
    if (asyncV2.success && syncV2.success) {
      expect(JSON.stringify(asyncV2.data)).toBe(JSON.stringify(syncV2.data))
    }

    const errorCases: unknown[] = [
      { ...validV1, extraRootKey: true },
      // Root unknown key + bad entry must keep both entry and root issues.
      {
        name: 'V1',
        owner: 'acme',
        extraRootKey: true,
        plugins: [sampleV1Entry(0, { id: 'INVALID' })]
      },
      {
        name: '',
        owner: 'acme',
        extraRootKey: true,
        plugins: [sampleV1Entry(0, { id: 'INVALID' })]
      },
      { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0, { extraEntryKey: true })] },
      { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0), sampleV1Entry(0)] },
      // Duplicate IDs + null/invalid-type entry must suppress superRefine duplicate issues like sync Zod.
      { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0), sampleV1Entry(0), null] },
      {
        name: 'V1',
        owner: 'acme',
        plugins: [sampleV1Entry(0), sampleV1Entry(0), sampleV1Entry(2, { id: 123 })]
      },
      // Duplicate IDs + continuable field errors must still emit duplicate issues like sync Zod.
      {
        name: 'V1',
        owner: 'acme',
        plugins: [sampleV1Entry(0), sampleV1Entry(0, { description: '' })]
      },
      {
        name: 'V1',
        owner: 'acme',
        plugins: [sampleV1Entry(0), sampleV1Entry(0, { extraEntryKey: true })]
      },
      {
        name: 'V1',
        owner: 'acme',
        plugins: [sampleV1Entry(0), sampleV1Entry(0), sampleV1Entry(2, { id: 'INVALID' })]
      },
      {
        name: 'V1',
        owner: 'acme',
        plugins: [sampleV1Entry(0, { source: { kind: 'git', url: 'file:///bad', ref: 'main' } })]
      },
      // Entry limit overflow (with and without root unknown key / bad entry).
      {
        name: 'V1',
        owner: 'acme',
        plugins: Array.from({ length: PLUGIN_MARKETPLACE_ENTRY_LIMIT + 1 }, (_, i) =>
          sampleV1Entry(i)
        )
      },
      {
        name: 'V1',
        owner: 'acme',
        extraRootKey: true,
        plugins: [
          sampleV1Entry(0, { id: 'INVALID' }),
          ...Array.from({ length: PLUGIN_MARKETPLACE_ENTRY_LIMIT }, (_, i) => sampleV1Entry(i + 1))
        ]
      },
      // Issue overflow count `(N more)` must match sync Zod verbatim.
      {
        name: 'Broken',
        owner: 'acme',
        plugins: Array.from({ length: PLUGIN_SCHEMA_ISSUE_LIMIT + 4 }, (_, i) =>
          sampleV1Entry(i, { id: `INVALID-${i}` })
        )
      },
      {
        name: 'Dups',
        owner: 'acme',
        plugins: Array.from({ length: PLUGIN_SCHEMA_ISSUE_LIMIT + 3 }, () => sampleV1Entry(0))
      }
    ]

    for (const raw of errorCases) {
      for (const [syncSchema, asyncParse] of [
        [pluginMarketplaceSchema, parsePluginMarketplaceAsync],
        [pluginMarketplaceListingSchema, parsePluginMarketplaceListingAsync]
      ] as const) {
        const syncErr = syncSchema.safeParse(raw)
        const asyncErr = await asyncParse(raw)
        expect(syncErr.success).toBe(false)
        expect(asyncErr.success).toBe(false)
        if (!syncErr.success && !asyncErr.success) {
          expect(formatPluginSchemaIssues(asyncErr.error.issues, raw)).toBe(
            formatPluginSchemaIssues(syncErr.error.issues, raw)
          )
          expect(asyncErr.error.issues.map((i) => i.path)).toEqual(
            syncErr.error.issues.map((i) => i.path)
          )
        }
      }
    }

    // v1 index file supports BOM and matches sync error formatting.
    const badV1Bytes = Buffer.from(`\uFEFF${JSON.stringify(errorCases[3])}`, 'utf8')
    let syncV1Msg = ''
    try {
      parsePluginMarketplaceIndex(PLUGIN_MARKETPLACE_FILENAME, badV1Bytes)
    } catch (error) {
      syncV1Msg = error instanceof Error ? error.message : String(error)
    }
    await expect(
      parsePluginMarketplaceIndexAsync(PLUGIN_MARKETPLACE_FILENAME, badV1Bytes)
    ).rejects.toThrow(syncV1Msg)
  })

  it('yields control to the event loop deterministically across chunks when parsing multi-entry catalogs', async () => {
    const rawV2 = {
      catalogVersion: PLUGIN_CATALOG_VERSION,
      name: 'Yield Test',
      owner: 'acme',
      plugins: Array.from({ length: 32 }, (_, i) => sampleV2Entry(i))
    }
    const rawListing = { name: 'Yield Listing', owner: 'acme', plugins: rawV2.plugins }

    const measureYields = async (run: () => Promise<{ success: boolean }>) => {
      const spy = vi.spyOn(globalThis, 'setTimeout')
      try {
        let interleavedTaskRan = false
        const promise = run()
        setTimeout(() => {
          interleavedTaskRan = true
        }, 0)
        const result = await promise
        expect(result.success).toBe(true)
        expect(interleavedTaskRan).toBe(true)
        return spy.mock.calls.length - 1
      } finally {
        spy.mockRestore()
      }
    }

    expect(await measureYields(() => parsePluginCatalogAsync(rawV2, { sliceBudgetMs: 0 }))).toBe(4)
    expect(
      await measureYields(() =>
        parsePluginMarketplaceListingAsync(rawListing, { sliceBudgetMs: 0 })
      )
    ).toBe(4)

    // Async image application also yields across slices while freezing updated releases.
    const parsedListing = await parsePluginCatalogListingAsync(rawV2)
    expect(parsedListing.success).toBe(true)
    if (parsedListing.success) {
      const iconHash = sha256Hex(makePngBytes(128, 128))
      const updates = parsedListing.data.plugins.map((_, index) => [
        {
          icon: {
            path: `assets/plugin-${index}/icon.png`,
            sha256: iconHash,
            width: 128,
            height: 128,
            alt: `Plugin ${index}`
          },
          screenshots: []
        }
      ])
      let updatedListing: Awaited<ReturnType<typeof withValidatedMarketplaceImages>> | undefined
      expect(
        await measureYields(async () => {
          updatedListing = await withValidatedMarketplaceImages(parsedListing.data, updates, {
            sliceBudgetMs: 0
          })
          return { success: true }
        })
      ).toBe(4)
      expect(isValidatedPluginListing(updatedListing)).toBe(true)
      expect(updatedListing!.plugins[0]!.releases![0]!.images).toEqual({
        icon: updates[0]![0]!.icon
      })
      expect(() => {
        updatedListing!.plugins[0]!.releases![0]!.images!.icon!.alt = 'MUTATED'
      }).toThrow(TypeError)
    }
  })

  it('normalizes empty images and empty screenshots arrays before the identity shortcut in extractCatalogImages', async () => {
    const validIcon = makePngBytes(128, 128)
    const validIconHash = sha256Hex(validIcon)
    const iconMeta = {
      path: 'assets/demo/icon.png',
      sha256: validIconHash,
      width: 128,
      height: 128,
      alt: 'Demo'
    }
    const parsed = await parsePluginCatalogListingAsync({
      catalogVersion: PLUGIN_CATALOG_VERSION,
      name: 'Empty Images',
      owner: 'acme',
      plugins: [
        sampleV2Entry(0, {
          releases: [
            { ...sampleV2Entry(0).releases[0], images: {} },
            { ...sampleV2Entry(0).releases[0], version: '1.0.1', images: { screenshots: [] } },
            {
              ...sampleV2Entry(0).releases[0],
              version: '1.0.2',
              images: { icon: iconMeta, screenshots: [] }
            }
          ]
        })
      ]
    })
    expect(parsed.success).toBe(true)
    if (!parsed.success) {
      return
    }
    const extracted = await extractCatalogImages(parsed.data, async (path) =>
      path === iconMeta.path ? validIcon : null
    )
    expect(isValidatedPluginListing(extracted.marketplace)).toBe(true)
    const releases = extracted.marketplace.plugins[0]!.releases!
    expect(releases[0]!.images).toBeUndefined()
    expect(releases[1]!.images).toBeUndefined()
    expect(releases[2]!.images).toEqual({ icon: iconMeta })
    expect('screenshots' in (releases[2]!.images ?? {})).toBe(false)
    expect(() => {
      releases[2]!.images!.icon!.alt = 'MUTATED'
    }).toThrow(TypeError)
  })
})

describe('PluginMarketplaceStore verified-marketplace fast path and cold snapshot reads', () => {
  async function createStoreHarness() {
    const root = await mkdtemp(join(tmpdir(), 'orca-marketplace-store-'))
    roots.push(root)
    const dataDir = join(root, 'plugins-data')
    const store = new PluginMarketplaceStore(dataDir)
    const source = await store.addSource({
      kind: 'git',
      url: 'https://github.com/acme/catalog.git',
      ref: 'main'
    })
    return { dataDir, store, source }
  }

  it('deep-freezes validated listings, enforces the trust boundary across fill, and validates unverified inputs', async () => {
    const { dataDir, store, source } = await createStoreHarness()
    const rawBytes = Buffer.from(
      JSON.stringify({
        catalogVersion: PLUGIN_CATALOG_VERSION,
        name: 'Acme',
        owner: 'acme',
        plugins: [sampleV2Entry(0)]
      })
    )
    const parsed = await parsePluginMarketplaceIndexAsync(PLUGIN_CATALOG_FILENAME, rawBytes)
    expect(isValidatedPluginListing(parsed)).toBe(true)

    // Validated listing is deeply frozen so callers cannot mutate IDs or push duplicates.
    expect(() => {
      parsed.plugins[0]!.id = 'INVALID'
    }).toThrow(TypeError)
    expect(() => {
      parsed.plugins.push(parsed.plugins[0]!)
    }).toThrow(TypeError)
    expect(() => {
      parsed.plugins[0]!.categories.push('themes')
    }).toThrow(TypeError)
    expect(() => {
      parsed.plugins[0]!.releases![0]!.version = '9.9.9'
    }).toThrow(TypeError)

    // An injected fill callback cannot smuggle invalid images or tamper with non-image fields.
    const validIcon = makePngBytes(128, 128)
    const validIconHash = sha256Hex(validIcon)
    const smuggled = await extractCatalogImages(
      parsed,
      async (path) => (path === 'plugins/demo/icon.png' ? validIcon : null),
      async (entry, read) => ({
        entry: {
          ...entry,
          id: 'INVALID',
          releases: [
            {
              ...entry.releases![0]!,
              version: 'TAMPERED',
              images: {
                icon: {
                  path: '../escape.png',
                  sha256: validIconHash,
                  width: 128,
                  height: 128,
                  alt: 'x'.repeat(200)
                }
              }
            }
          ]
        },
        readBlob: read
      })
    )
    expect(isValidatedPluginListing(smuggled.marketplace)).toBe(true)
    expect(smuggled.marketplace.plugins[0]!.id).toBe('acme.plugin-0')
    expect(smuggled.marketplace.plugins[0]!.releases![0]!.version).toBe('1.0.0')
    expect(smuggled.marketplace.plugins[0]!.releases![0]!.images).toBeUndefined()
    expect(() => {
      smuggled.marketplace.plugins[0]!.id = 'INVALID'
    }).toThrow(TypeError)

    // Valid filled images pass schema validation and remain deeply frozen on the marked listing.
    const filledValid = await extractCatalogImages(
      parsed,
      async (path) => (path === 'plugins/demo/icon.png' ? validIcon : null),
      async (entry, read) => ({
        entry: {
          ...entry,
          releases: [
            {
              ...entry.releases![0]!,
              images: {
                icon: {
                  path: 'plugins/demo/icon.png',
                  sha256: validIconHash,
                  width: 128,
                  height: 128,
                  alt: 'Demo'
                }
              }
            }
          ]
        },
        readBlob: read
      })
    )
    expect(isValidatedPluginListing(filledValid.marketplace)).toBe(true)
    expect(filledValid.marketplace.plugins[0]!.releases![0]!.images?.icon?.alt).toBe('Demo')
    expect(() => {
      filledValid.marketplace.plugins[0]!.releases![0]!.images!.icon!.alt = 'MUTATED'
    }).toThrow(TypeError)

    // Already-validated listing skips re-validation and preserves object identity.
    const savedValidated = await store.writeSnapshot({
      source,
      marketplaceCommit: 'a'.repeat(40),
      fetchedAt: 100,
      marketplace: filledValid.marketplace
    })
    expect(savedValidated.marketplace).toBe(filledValid.marketplace)

    // Unmarked clones undergo full async validation and become frozen & marked.
    const cloned = { ...filledValid.marketplace, plugins: [sampleV2Entry(0)] }
    expect(isValidatedPluginListing(cloned)).toBe(false)
    const savedCloned = await store.writeSnapshot({
      source,
      marketplaceCommit: 'b'.repeat(40),
      fetchedAt: 200,
      marketplace: cloned
    })
    expect(savedCloned.marketplace).not.toBe(cloned)
    expect(isValidatedPluginListing(savedCloned.marketplace)).toBe(true)
    expect(Object.isFrozen(savedCloned.marketplace.plugins[0])).toBe(true)

    // Invalid unverified listings, duplicates, and invalid envelopes are strictly rejected.
    await expect(
      store.writeSnapshot({
        source,
        marketplaceCommit: 'c'.repeat(40),
        marketplace: { name: 'Acme', owner: 'acme', plugins: [sampleV2Entry(0, { id: 'INVALID' })] }
      })
    ).rejects.toThrow(/invalid qualified plugin key/)
    await expect(
      store.writeSnapshot({
        source,
        marketplaceCommit: 'c'.repeat(40),
        marketplace: { ...parsed, plugins: [sampleV2Entry(0), sampleV2Entry(0)] }
      })
    ).rejects.toThrow(/duplicate plugin id/)
    await expect(
      store.writeSnapshot({
        source,
        marketplaceCommit: 'not-a-valid-commit',
        marketplace: parsed
      })
    ).rejects.toThrow()

    // Cold v2 and legacy v1 snapshot reads validate asynchronously, freeze, and mark listings.
    const coldStore = new PluginMarketplaceStore(dataDir)
    const coldSnapshot = await coldStore.readSnapshot(source.id)
    expect(coldSnapshot?.schemaVersion).toBe(2)
    expect(isValidatedPluginListing(coldSnapshot?.marketplace)).toBe(true)
    expect(Object.isFrozen(coldSnapshot?.marketplace.plugins[0])).toBe(true)

    const legacySource = await coldStore.addSource({
      kind: 'git',
      url: 'https://github.com/acme/legacy.git',
      ref: 'main'
    })
    const snapshotsDir = join(dataDir, 'marketplaces', 'snapshots')
    await mkdir(snapshotsDir, { recursive: true })
    await writeFile(
      join(snapshotsDir, `${legacySource.id}.json`),
      JSON.stringify({
        schemaVersion: 1,
        sourceId: legacySource.id,
        source: legacySource.source,
        marketplaceCommit: 'd'.repeat(40),
        fetchedAt: 300,
        marketplace: { name: 'Legacy', owner: 'acme', plugins: [sampleV1Entry(0)] }
      })
    )
    const legacySnapshot = await coldStore.readSnapshot(legacySource.id)
    expect(legacySnapshot?.schemaVersion).toBe(1)
    expect(isValidatedPluginListing(legacySnapshot?.marketplace)).toBe(true)
    expect(Object.isFrozen(legacySnapshot?.marketplace.plugins[0])).toBe(true)
  })

  it('writes and caches snapshots under validated envelope.sourceId even if caller mutates input.source.id', async () => {
    const { dataDir, store, source } = await createStoreHarness()
    const otherSource = await store.addSource({
      kind: 'git',
      url: 'https://github.com/acme/other.git',
      ref: 'main'
    })
    const mutableSource = { ...source }
    const originalId = source.id

    const writePromise = store.writeSnapshot({
      source: mutableSource,
      marketplaceCommit: 'a'.repeat(40),
      fetchedAt: 100,
      marketplace: { name: 'Acme', owner: 'acme', plugins: [sampleV2Entry(0)] }
    })
    // Mutate caller-owned source.id while async listing validation and disk I/O are pending.
    mutableSource.id = otherSource.id

    const saved = await writePromise
    expect(saved.sourceId).toBe(originalId)
    expect(await store.readSnapshot(originalId)).toBe(saved)
    expect(await store.readSnapshot(otherSource.id)).toBeNull()
    await expect(
      access(join(dataDir, 'marketplaces', 'snapshots', `${originalId}.v2.json`))
    ).resolves.toBeUndefined()
    await expect(
      access(join(dataDir, 'marketplaces', 'snapshots', `${otherSource.id}.v2.json`))
    ).rejects.toThrow()
  })

  it('does not let a racing failed cold read evict a newer valid writeSnapshot cache entry', async () => {
    const { dataDir, store, source } = await createStoreHarness()
    const snapshotsDir = join(dataDir, 'marketplaces', 'snapshots')
    await mkdir(snapshotsDir, { recursive: true })
    await writeFile(
      join(snapshotsDir, `${source.id}.v2.json`),
      JSON.stringify({
        schemaVersion: 2,
        sourceId: source.id,
        source: source.source,
        marketplaceCommit: 'a'.repeat(40),
        fetchedAt: 100,
        marketplace: { name: 'Broken', owner: 'acme', plugins: [{ id: 'INVALID' }] }
      })
    )

    const validListing = await parsePluginMarketplaceIndexAsync(
      PLUGIN_CATALOG_FILENAME,
      Buffer.from(
        JSON.stringify({
          catalogVersion: PLUGIN_CATALOG_VERSION,
          name: 'Valid',
          owner: 'acme',
          plugins: [sampleV2Entry(0)]
        })
      )
    )

    // Hold the first yieldToEventLoop() inside readSnapshotFile so writeSnapshot overtakes it deterministically.
    const originalSetTimeout = globalThis.setTimeout
    let releaseReadYield: (() => void) | null = null
    let resolveYieldReached!: () => void
    const yieldReached = new Promise<void>((resolve) => {
      resolveYieldReached = resolve
    })
    const interceptTimeout = Object.assign(
      (
        ...[handler, delay, ...args]: Parameters<typeof setTimeout>
      ): ReturnType<typeof setTimeout> => {
        if (!releaseReadYield && delay === 0 && typeof handler === 'function') {
          releaseReadYield = () => {
            handler(...args)
          }
          resolveYieldReached()
          const timer = originalSetTimeout(() => undefined, 0)
          clearTimeout(timer)
          return timer
        }
        return originalSetTimeout(handler, delay, ...args)
      },
      { __promisify__: originalSetTimeout.__promisify__ }
    )
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(interceptTimeout)

    let failedRead: Promise<unknown>
    let written: Awaited<ReturnType<PluginMarketplaceStore['writeSnapshot']>>
    try {
      failedRead = store.readSnapshot(source.id)
      await yieldReached
      spy.mockRestore()
      written = await store.writeSnapshot({
        source,
        marketplaceCommit: 'b'.repeat(40),
        fetchedAt: 200,
        marketplace: validListing
      })
      releaseReadYield!()
      await expect(failedRead).rejects.toThrow(/marketplace snapshot is invalid/)
    } finally {
      spy.mockRestore()
    }

    // The obsolete failed read must not have deleted the newer write from the warm cache.
    expect(await store.readSnapshot(source.id)).toBe(written)
  })
})

describe('fillMonorepoReleaseImages validation', () => {
  it('rejects manifest-filled images with invalid alt or oversized dimensions at fill time', async () => {
    const catalogUrl = 'https://github.com/acme/plugins.git'
    const baseEntry: PluginMarketplaceEntry = {
      id: 'acme.demo',
      source: { kind: 'git', url: catalogUrl, ref: 'main', path: 'plugins/demo' },
      categories: [],
      releases: [
        {
          version: '1.0.0',
          commit: 'a'.repeat(40),
          contentHash: 'b'.repeat(64),
          execution: 'data',
          minimumOrca: '1.0.0'
        }
      ]
    }
    const validIconPng = makePngBytes(128, 128)
    const makeReader = (manifestObj: Record<string, unknown>, iconBytes: Buffer) => {
      const files = new Map<string, Buffer>([
        ['plugins/demo/orca-plugin.json', Buffer.from(JSON.stringify(manifestObj), 'utf8')],
        ['plugins/demo/icon.png', iconBytes]
      ])
      return async (path: string) => files.get(path) ?? null
    }

    // Valid manifest name and valid 128x128 PNG populates images.icon.
    const valid = await fillMonorepoReleaseImages(
      baseEntry,
      catalogUrl,
      makeReader({ name: 'Demo Plugin', icon: 'icon.png' }, validIconPng)
    )
    expect(valid.entry.releases?.[0]?.images?.icon?.alt).toBe('Demo Plugin')

    // Overlong manifest.name (>160 chars) fails alt schema and strips images at fill time.
    const tooLongAlt = await fillMonorepoReleaseImages(
      baseEntry,
      catalogUrl,
      makeReader({ name: 'x'.repeat(161), icon: 'icon.png' }, validIconPng)
    )
    expect(tooLongAlt.entry.releases?.[0]?.images).toBeUndefined()

    // Empty manifest.name fails alt min(1) schema and strips images at fill time.
    const emptyAlt = await fillMonorepoReleaseImages(
      baseEntry,
      catalogUrl,
      makeReader({ name: '', icon: 'icon.png' }, validIconPng)
    )
    expect(emptyAlt.entry.releases?.[0]?.images).toBeUndefined()

    // Oversized image dimensions (>4096) are rejected even if cached in header memo.
    const memo = createCatalogBufferMemo()
    memo.headers.set(validIconPng, { format: 'png', width: 5000, height: 5000 })
    const oversized = await fillMonorepoReleaseImages(
      baseEntry,
      catalogUrl,
      makeReader({ name: 'Demo Plugin', icon: 'icon.png' }, validIconPng),
      memo
    )
    expect(oversized.entry.releases?.[0]?.images).toBeUndefined()
  })
})
