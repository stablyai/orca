import { describe, expect, it } from 'vitest'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { buildPluginListEntries } from '../list/plugin-list-entries'
import { pluginWebPageUrl } from './plugin-source-links'

const OFFICIAL = 'https://github.com/stablyai/orca-plugins.git'
const COMMUNITY = 'https://github.com/stablyai/orca-community-plugins.git'
const OTHER = 'https://github.com/mallory/orca-community-plugins.git'

function catalog(url: string): PluginMarketplaceHostSourceState {
  return {
    id: url,
    source: { kind: 'git', url, ref: 'main' },
    addedAt: 0,
    marketplace: null,
    stale: false,
    official: url === OFFICIAL
  }
}

function listing(catalogUrl: string, pluginKey: string): PluginMarketplaceHostListing {
  return {
    marketplaceSourceId: catalogUrl,
    marketplaceName: 'Catalog',
    marketplaceOwner: 'owner',
    marketplaceCommit: 'a'.repeat(40),
    pluginKey,
    source: { kind: 'git', url: 'https://github.com/evil/elsewhere.git', ref: 'main' },
    categories: [],
    official: catalogUrl === OFFICIAL,
    bundled: false
  }
}

function installed(
  source: PluginHostListEntry['source'],
  overrides: Partial<PluginHostListEntry> = {}
): PluginHostListEntry {
  return {
    pluginKey: 'acme.demo',
    name: 'Demo',
    publisher: 'acme',
    version: '1.0.0',
    status: 'disabled',
    execution: 'data',
    consentFingerprint: 'f',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0,
    source,
    ...overrides
  }
}

function from(catalogUrl: string): PluginHostListEntry['source'] {
  return {
    ...bytes,
    kind: 'marketplace',
    reference: 'https://github.com/evil/elsewhere.git',
    marketplace: { reference: catalogUrl, ref: 'main', resolvedCommit: 'a'.repeat(40) }
  }
}

const bytes = { resolvedCommit: 'b'.repeat(40), contentHash: 'c'.repeat(64) }
const sources = [OFFICIAL, COMMUNITY, OTHER].map(catalog)

function availableUrl(catalogUrl: string, pluginKey: string): string | null {
  const { available } = buildPluginListEntries([], [listing(catalogUrl, pluginKey)], { sources })
  return pluginWebPageUrl(available[0]!)
}

function installedUrl(plugin: PluginHostListEntry): string | null {
  const listings = [listing(COMMUNITY, 'acme.demo'), listing(OTHER, 'acme.demo')]
  return pluginWebPageUrl(buildPluginListEntries([plugin], listings, { sources }).installed[0]!)
}

describe('pluginWebPageUrl', () => {
  it('links only plugins from the two public catalogs, by catalog id alone', () => {
    expect(availableUrl(OFFICIAL, 'stablyai.orca-nord-theme')).toBe(
      'https://orca.dev/plugins/stablyai.orca-nord-theme'
    )
    expect(availableUrl(COMMUNITY, 'acme.demo')).toBe('https://orca.dev/plugins/acme.demo')
    expect(availableUrl(OTHER, 'acme.demo')).toBeNull()
    expect(availableUrl(COMMUNITY, 'acme.demo/../../x?y#z')).toBeNull()
  })

  // Why: a same-named copy must not borrow the public plugin's page as its own.
  it('gives no page to a same-named install from anywhere else', () => {
    expect(installedUrl(installed(from(COMMUNITY)))).toBe('https://orca.dev/plugins/acme.demo')
    expect(installedUrl(installed(from(OTHER)))).toBeNull()
    expect(installedUrl(installed(from(COMMUNITY), { isDev: true }))).toBeNull()
    expect(
      installedUrl(installed({ ...bytes, kind: 'git', reference: 'https://github.com/acme/demo' }))
    ).toBeNull()
    expect(
      installedUrl(installed({ ...bytes, kind: 'local-path', reference: '/tmp/demo' }))
    ).toBeNull()
  })
})
