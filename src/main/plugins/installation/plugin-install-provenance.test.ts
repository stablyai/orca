import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parsePluginLockfile,
  serializePluginLockfile,
  type PluginLockEntry
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  readPluginInstallProvenance,
  recordedCatalogClaims,
  writePluginInstallProvenance
} from './plugin-install-provenance'

const CATALOG_SOURCE: PluginLockEntry['source'] = {
  kind: 'marketplace',
  marketplace: {
    url: 'https://github.com/stablyai/orca-plugins.git',
    ref: 'main',
    resolvedCommit: 'a'.repeat(40)
  },
  plugin: { url: 'https://github.com/stablyai/orca-good.git', ref: 'v1.0.0' }
}

/** A record written before the attestation existed. */
const LEGACY: PluginLockEntry = {
  pluginKey: 'stablyai.good',
  version: '1.0.0',
  source: CATALOG_SOURCE,
  resolvedCommit: 'b'.repeat(40),
  contentHash: 'c'.repeat(64),
  consentFingerprint: 'fingerprint',
  installedAt: 1
}

const ENTRY: PluginLockEntry = { ...LEGACY, officialListing: true }

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('recordedCatalogClaims', () => {
  it('stores the listing attestation for a catalog install, whichever way it went', () => {
    expect(recordedCatalogClaims(CATALOG_SOURCE, undefined, true)).toEqual({
      officialListing: true
    })
    expect(recordedCatalogClaims(CATALOG_SOURCE, undefined, false)).toEqual({
      officialListing: false
    })
    expect(recordedCatalogClaims(CATALOG_SOURCE, undefined, undefined)).toEqual({})
  })

  it('stores no catalog claim for a direct repository or folder', () => {
    const git = { kind: 'git' as const, url: 'https://github.com/acme/good.git', ref: '' }
    expect(recordedCatalogClaims(git, undefined, true)).toEqual({})
    const folder = { kind: 'local-path' as const, path: '/plugins/good' }
    expect(recordedCatalogClaims(folder, undefined, true)).toEqual({})
  })
})

describe('official listing attestation', () => {
  it('survives the lockfile and the immutable provenance record', async () => {
    const lock = parsePluginLockfile(
      JSON.parse(
        JSON.stringify(
          serializePluginLockfile({ version: 1, plugins: { [ENTRY.pluginKey]: ENTRY } })
        )
      )
    )
    expect(lock.plugins[ENTRY.pluginKey]?.officialListing).toBe(true)

    const pluginDir = await mkdtemp(join(tmpdir(), 'orca-plugin-provenance-'))
    roots.push(pluginDir)
    await writePluginInstallProvenance(pluginDir, ENTRY)
    expect((await readPluginInstallProvenance(pluginDir, ENTRY.contentHash))?.officialListing).toBe(
      true
    )
  })

  it('reads a record without the attestation, or with a malformed one, as unattested', () => {
    const lock = parsePluginLockfile({
      version: 1,
      plugins: {
        [LEGACY.pluginKey]: LEGACY,
        'acme.other': { ...LEGACY, pluginKey: 'acme.other', officialListing: 'yes' }
      }
    })

    expect(lock.plugins[LEGACY.pluginKey]).toBeDefined()
    expect(lock.plugins[LEGACY.pluginKey]?.officialListing).toBeUndefined()
    expect(lock.plugins['acme.other']).toBeDefined()
    expect(lock.plugins['acme.other']?.officialListing).toBeUndefined()
  })
})
