import { describe, expect, it } from 'vitest'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  pluginInstallSourceLines,
  type PluginInstallSourceInfo
} from '../../../shared/plugins/installation/plugin-install-source-info'
import { keptSourceInfo } from './plugin-cli-install-identity'

const OFFICIAL_CATALOG_URL = 'https://github.com/stablyai/orca-plugins.git'
const OFFICIAL_PLUGIN_URL = 'https://github.com/stablyai/orca-good.git'
const EXTERNAL_PLUGIN_URL = 'https://github.com/acme/good.git'
const KEPT_COMMIT = 'a'.repeat(40)
const REQUESTED_COMMIT = 'b'.repeat(40)

/** An approved request from Orca's official catalog for an official plugin. */
const OFFICIAL_REQUEST: PluginInstallSourceInfo = {
  kind: 'catalog',
  official: true,
  publisher: 'acme',
  repository: 'github.com/stablyai/orca-good',
  url: OFFICIAL_PLUGIN_URL,
  ref: 'v2.0.0',
  commit: REQUESTED_COMMIT,
  path: null,
  catalog: { id: 'official', name: 'Orca catalog', url: OFFICIAL_CATALOG_URL, official: true }
}

function record(
  source: PluginLockEntry['source'],
  extra: Partial<PluginLockEntry> = {}
): PluginLockEntry {
  return {
    pluginKey: 'acme.good',
    version: '1.0.0',
    source,
    resolvedCommit: KEPT_COMMIT,
    contentHash: 'c'.repeat(64),
    consentFingerprint: 'fingerprint',
    installedAt: 1,
    ...extra
  }
}

function hasTrustWarning(source: PluginInstallSourceInfo): boolean {
  return pluginInstallSourceLines(source).some((line) => line.startsWith('Make sure you trust'))
}

function catalogRecord(pluginUrl: string, extra: Partial<PluginLockEntry> = {}): PluginLockEntry {
  return record(
    {
      kind: 'marketplace',
      marketplace: { url: OFFICIAL_CATALOG_URL, ref: 'main', resolvedCommit: 'd'.repeat(40) },
      plugin: { url: pluginUrl, ref: 'v1.0.0' }
    },
    extra
  )
}

describe('keptSourceInfo', () => {
  it('reports a kept external repository with its own ref and commit and keeps its trust warning', () => {
    const kept = keptSourceInfo(
      record({ kind: 'git', url: EXTERNAL_PLUGIN_URL, ref: 'v1.0.0' }),
      OFFICIAL_REQUEST
    )

    expect(kept).toMatchObject({
      kind: 'git',
      official: false,
      repository: 'github.com/acme/good',
      url: EXTERNAL_PLUGIN_URL,
      ref: 'v1.0.0',
      commit: KEPT_COMMIT,
      catalog: null
    })
    expect(pluginInstallSourceLines(kept)[0]).toBe(
      `Source: github.com/acme/good (v1.0.0) at commit ${'a'.repeat(12)}.`
    )
    expect(hasTrustWarning(kept)).toBe(true)
  })

  it('never marks an external repository listed by the official catalog official', () => {
    for (const officialListing of [undefined, true, false]) {
      const kept = keptSourceInfo(
        catalogRecord(
          EXTERNAL_PLUGIN_URL,
          officialListing === undefined ? {} : { officialListing }
        ),
        OFFICIAL_REQUEST
      )
      expect(kept.official).toBe(false)
      expect(kept.catalog?.official).toBe(true)
      expect(hasTrustWarning(kept)).toBe(true)
    }
  })

  it('keeps a stored attestation that the listing was not official', () => {
    const kept = keptSourceInfo(
      catalogRecord(OFFICIAL_PLUGIN_URL, { officialListing: false }),
      OFFICIAL_REQUEST
    )

    expect(kept.official).toBe(false)
  })

  it('reports an attested official record with its own commit and the catalog it came from', () => {
    const kept = keptSourceInfo(
      catalogRecord(OFFICIAL_PLUGIN_URL, { officialListing: true }),
      OFFICIAL_REQUEST
    )

    expect(kept).toMatchObject({
      kind: 'catalog',
      official: true,
      url: OFFICIAL_PLUGIN_URL,
      ref: 'v1.0.0',
      commit: KEPT_COMMIT,
      catalog: OFFICIAL_REQUEST.catalog
    })
    expect(hasTrustWarning(kept)).toBe(false)
  })

  it('reads a record from before the attestation by its own official catalog and organization', () => {
    expect(keptSourceInfo(catalogRecord(OFFICIAL_PLUGIN_URL), OFFICIAL_REQUEST).official).toBe(true)
  })

  it('names a kept record from another catalog by its own URL, never as official', () => {
    const otherCatalog = 'https://github.com/acme/catalog.git'
    const kept = keptSourceInfo(
      record({
        kind: 'marketplace',
        marketplace: { url: otherCatalog, ref: 'main', resolvedCommit: 'd'.repeat(40) },
        plugin: { url: OFFICIAL_PLUGIN_URL, ref: 'v1.0.0' }
      }),
      OFFICIAL_REQUEST
    )

    expect(kept.official).toBe(false)
    expect(kept.catalog).toMatchObject({ name: '', url: otherCatalog, official: false })
  })

  it('reports a kept local folder with its trust warning', () => {
    const kept = keptSourceInfo(
      record({ kind: 'local-path', path: '/plugins/good' }, { resolvedCommit: null }),
      OFFICIAL_REQUEST
    )

    expect(kept).toMatchObject({ kind: 'local-path', official: false, path: '/plugins/good' })
    expect(pluginInstallSourceLines(kept)).toEqual([
      'Source: the folder /plugins/good on the Orca host.',
      'Publisher: acme.',
      'Make sure you trust this folder: Orca has not checked it, so only install it if you trust where it came from.'
    ])
  })

  it('reports a kept bundled copy as Orca own, without a repository', () => {
    const kept = keptSourceInfo(
      record(
        { kind: 'bundled', bundleId: 'stablyai.good' },
        { pluginKey: 'stablyai.good', resolvedCommit: null }
      ),
      OFFICIAL_REQUEST
    )

    expect(kept).toMatchObject({ kind: 'bundled', official: true, url: null, commit: null })
    expect(pluginInstallSourceLines(kept)).toEqual([
      'Source: the copy bundled with Orca.',
      'Publisher: stablyai.'
    ])
  })
})
