import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parsePluginCatalogAsync,
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION,
  pluginCatalogSchema
} from '#shared/plugins/catalog/plugin-catalog'
import {
  isValidatedPluginMarketplace,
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
    expect(isValidatedPluginMarketplace(asyncIndex)).toBe(true)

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
    expect(asyncTrimmed.success).toBe(true)
    expect(syncTrimmed.success).toBe(true)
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

  it('matches sync strict v1 and v2 listing schemas on output, unknown keys, duplicate IDs, entry limits, and issue paths', async () => {
    const validV1 = { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0), sampleV1Entry(1)] }
    const validV2 = { name: 'V2', owner: 'acme', plugins: [sampleV2Entry(0), sampleV2Entry(1)] }

    const asyncV1 = await parsePluginMarketplaceAsync(validV1)
    const syncV1 = pluginMarketplaceSchema.safeParse(validV1)
    expect(asyncV1.success && syncV1.success).toBe(true)
    if (asyncV1.success && syncV1.success) {
      expect(JSON.stringify(asyncV1.data)).toBe(JSON.stringify(syncV1.data))
    }

    const asyncV2 = await parsePluginMarketplaceListingAsync(validV2)
    const syncV2 = pluginMarketplaceListingSchema.safeParse(validV2)
    expect(asyncV2.success && syncV2.success).toBe(true)
    if (asyncV2.success && syncV2.success) {
      expect(JSON.stringify(asyncV2.data)).toBe(JSON.stringify(syncV2.data))
    }

    const errorCases: unknown[] = [
      { ...validV1, extraRootKey: true },
      { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0, { extraEntryKey: true })] },
      { name: 'V1', owner: 'acme', plugins: [sampleV1Entry(0), sampleV1Entry(0)] },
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
      {
        name: 'V1',
        owner: 'acme',
        plugins: Array.from({ length: PLUGIN_MARKETPLACE_ENTRY_LIMIT + 1 }, (_, i) =>
          sampleV1Entry(i)
        )
      }
    ]

    for (const raw of errorCases) {
      const syncV1Err = pluginMarketplaceSchema.safeParse(raw)
      const asyncV1Err = await parsePluginMarketplaceAsync(raw)
      expect(syncV1Err.success).toBe(false)
      expect(asyncV1Err.success).toBe(false)
      if (!syncV1Err.success && !asyncV1Err.success) {
        expect(formatPluginSchemaIssues(asyncV1Err.error.issues, raw)).toBe(
          formatPluginSchemaIssues(syncV1Err.error.issues, raw)
        )
        expect(asyncV1Err.error.issues.map((i) => i.path)).toEqual(
          syncV1Err.error.issues.map((i) => i.path)
        )
      }

      const syncV2Err = pluginMarketplaceListingSchema.safeParse(raw)
      const asyncV2Err = await parsePluginMarketplaceListingAsync(raw)
      expect(syncV2Err.success).toBe(false)
      expect(asyncV2Err.success).toBe(false)
      if (!syncV2Err.success && !asyncV2Err.success) {
        expect(formatPluginSchemaIssues(asyncV2Err.error.issues, raw)).toBe(
          formatPluginSchemaIssues(syncV2Err.error.issues, raw)
        )
        expect(asyncV2Err.error.issues.map((i) => i.path)).toEqual(
          syncV2Err.error.issues.map((i) => i.path)
        )
      }
    }

    // Caps collected issues at PLUGIN_SCHEMA_ISSUE_LIMIT on malformed large inputs.
    const manyBadEntries = {
      name: 'Broken',
      owner: 'acme',
      plugins: Array.from({ length: PLUGIN_SCHEMA_ISSUE_LIMIT + 10 }, () => ({ id: 'INVALID' }))
    }
    const cappedResult = await parsePluginMarketplaceAsync(manyBadEntries)
    expect(cappedResult.success).toBe(false)
    if (!cappedResult.success) {
      expect(cappedResult.error.issues).toHaveLength(PLUGIN_SCHEMA_ISSUE_LIMIT)
    }

    // v1 index file supports BOM and matches sync error formatting.
    const badV1Bytes = Buffer.from(`\uFEFF${JSON.stringify(errorCases[1])}`, 'utf8')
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

  it('yields control to the event loop across chunks when parsing multi-entry catalogs', async () => {
    const rawV2 = {
      catalogVersion: PLUGIN_CATALOG_VERSION,
      name: 'Yield Test',
      owner: 'acme',
      plugins: Array.from({ length: 32 }, (_, i) => sampleV2Entry(i))
    }

    let timerTicksDuringV2 = 0
    let doneV2 = false
    const tickV2 = () => {
      if (!doneV2) {
        timerTicksDuringV2 += 1
        setTimeout(tickV2, 0)
      }
    }
    setTimeout(tickV2, 0)
    const parsedV2 = await parsePluginCatalogAsync(rawV2, { sliceBudgetMs: 0 })
    doneV2 = true
    expect(parsedV2.success).toBe(true)
    expect(timerTicksDuringV2).toBeGreaterThan(0)

    const rawListing = { name: 'Yield Listing', owner: 'acme', plugins: rawV2.plugins }
    let timerTicksDuringListing = 0
    let doneListing = false
    const tickListing = () => {
      if (!doneListing) {
        timerTicksDuringListing += 1
        setTimeout(tickListing, 0)
      }
    }
    setTimeout(tickListing, 0)
    const parsedListing = await parsePluginMarketplaceListingAsync(rawListing, { sliceBudgetMs: 0 })
    doneListing = true
    expect(parsedListing.success).toBe(true)
    expect(timerTicksDuringListing).toBeGreaterThan(0)
  })
})

describe('PluginMarketplaceStore verified-marketplace fast path and cold snapshot reads', () => {
  it('skips redundant re-validation for validated objects while still validating envelopes and unverified inputs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-marketplace-store-'))
    roots.push(root)
    const dataDir = join(root, 'plugins-data')
    const store = new PluginMarketplaceStore(dataDir)
    const source = await store.addSource({
      kind: 'git',
      url: 'https://github.com/acme/catalog.git',
      ref: 'main'
    })

    const rawBytes = Buffer.from(
      JSON.stringify({
        catalogVersion: PLUGIN_CATALOG_VERSION,
        name: 'Acme',
        owner: 'acme',
        plugins: [sampleV2Entry(0)]
      })
    )
    const parsed = await parsePluginMarketplaceIndexAsync(PLUGIN_CATALOG_FILENAME, rawBytes)
    expect(isValidatedPluginMarketplace(parsed)).toBe(true)

    const extracted = await extractCatalogImages(parsed, async () => null)
    expect(isValidatedPluginMarketplace(extracted.marketplace)).toBe(true)

    // Already-validated marketplace skips full Zod re-validation and preserves object identity.
    const savedValidated = await store.writeSnapshot({
      source,
      marketplaceCommit: 'a'.repeat(40),
      fetchedAt: 100,
      marketplace: extracted.marketplace
    })
    expect(savedValidated.marketplace).toBe(extracted.marketplace)

    // Shallow clone is NOT in the validated WeakSet: writeSnapshot runs full async validation
    // (producing a freshly parsed marketplace object and marking it validated).
    const cloned = { ...extracted.marketplace, plugins: [sampleV2Entry(0)] }
    expect(isValidatedPluginMarketplace(cloned)).toBe(false)
    const savedCloned = await store.writeSnapshot({
      source,
      marketplaceCommit: 'b'.repeat(40),
      fetchedAt: 200,
      marketplace: cloned
    })
    expect(savedCloned.marketplace).not.toBe(cloned)
    expect(isValidatedPluginMarketplace(savedCloned.marketplace)).toBe(true)

    // Invalid unverified marketplace is strictly rejected with ['marketplace', ...] paths.
    const invalidMarketplace = {
      name: 'Acme',
      owner: 'acme',
      plugins: [sampleV2Entry(0, { id: 'INVALID' })]
    }
    await expect(
      store.writeSnapshot({
        source,
        marketplaceCommit: 'c'.repeat(40),
        marketplace: invalidMarketplace
      })
    ).rejects.toThrow(/invalid qualified plugin key/)

    // Mutated/cloned marketplace with duplicate plugin IDs is also rejected.
    await expect(
      store.writeSnapshot({
        source,
        marketplaceCommit: 'c'.repeat(40),
        marketplace: { ...extracted.marketplace, plugins: [sampleV2Entry(0), sampleV2Entry(0)] }
      })
    ).rejects.toThrow(/duplicate plugin id/)

    // Invalid envelope fields are still rejected even when marketplace is already validated.
    await expect(
      store.writeSnapshot({
        source,
        marketplaceCommit: 'not-a-valid-commit',
        marketplace: extracted.marketplace
      })
    ).rejects.toThrow()

    // Cold read from a fresh store instance validates asynchronously and marks marketplace validated.
    const coldStore = new PluginMarketplaceStore(dataDir)
    const coldSnapshot = await coldStore.readSnapshot(source.id)
    expect(coldSnapshot?.schemaVersion).toBe(2)
    expect(isValidatedPluginMarketplace(coldSnapshot?.marketplace)).toBe(true)

    // Legacy v1 snapshot (<id>.json) is also validated and marked on cold read.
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
    expect(isValidatedPluginMarketplace(legacySnapshot?.marketplace)).toBe(true)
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
