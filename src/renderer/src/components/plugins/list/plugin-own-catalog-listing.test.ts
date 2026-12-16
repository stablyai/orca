import { describe, expect, it } from 'vitest'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import { ownCatalogListing } from './plugin-own-catalog-listing'

const pluginKey = 'acme.demo'
const CATALOG_URL = 'https://github.com/example/catalog'
const plugin = {
  source: {
    kind: 'marketplace' as const,
    reference: 'https://github.com/acme/demo.git',
    resolvedCommit: 'e'.repeat(40),
    contentHash: 'f'.repeat(64),
    marketplace: { reference: CATALOG_URL, ref: 'main', resolvedCommit: 'a'.repeat(40) }
  }
}

function catalog(id: string, url: string, ref = 'main'): PluginMarketplaceHostSourceState {
  return {
    id,
    source: { kind: 'git', url, ref },
    addedAt: 0,
    marketplace: null,
    stale: false,
    official: false
  }
}

function listing(marketplaceSourceId: string): PluginMarketplaceHostListing {
  return {
    marketplaceSourceId,
    marketplaceName: 'Example',
    marketplaceOwner: 'example',
    marketplaceCommit: 'b'.repeat(40),
    pluginKey,
    source: { kind: 'git', url: plugin.source.reference, ref: 'main' },
    categories: [],
    official: false,
    bundled: false
  }
}

function own(sources: PluginMarketplaceHostSourceState[], listedBy: string[]) {
  const { listing: found, ownCatalog } = ownCatalogListing(plugin, listedBy.map(listing), sources)
  return { sourceId: found?.marketplaceSourceId, ownCatalog }
}

describe('ownCatalogListing for a catalog re-registered under another URL spelling', () => {
  it('offers the update from the one re-added spelling, not another owner, port or ref', () => {
    const sources = [
      catalog('evil', 'https://github.com/evil/catalog'),
      catalog('port', 'https://github.com:8443/example/catalog'),
      catalog('release', CATALOG_URL, 'release'),
      catalog('readded', `${CATALOG_URL}.git`)
    ]
    expect(own(sources, ['evil', 'port', 'release', 'readded'])).toEqual({
      sourceId: 'readded',
      ownCatalog: true
    })
  })

  it('offers no update when the exact spelling is configured but does not list the plugin', () => {
    const sources = [catalog('exact', CATALOG_URL), catalog('readded', `${CATALOG_URL}.git`)]
    expect(own(sources, ['readded']).ownCatalog).toBe(false)
  })

  it('offers no update when two other spellings are registered', () => {
    const sources = [
      catalog('dot-git', `${CATALOG_URL}.git`),
      catalog('ssh', 'git@github.com:example/catalog')
    ]
    expect(own(sources, ['dot-git', 'ssh']).ownCatalog).toBe(false)
  })
})
