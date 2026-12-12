import { serialize } from 'node:v8'
import { expect, it } from 'vitest'
import { pluginMarketplaceListingSchema } from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginMarketplaceListing, pluginViewListing } from './plugin-marketplace-projection'

it('sends the plugins view release records without image records, keeping the shown images', () => {
  const cover = {
    path: 'a/cover.png',
    alt: 'Cover',
    sha256: 'c'.repeat(64),
    width: 800,
    height: 500
  }
  const marketplace = pluginMarketplaceListingSchema.parse({
    name: 'Catalog',
    owner: 'acme',
    plugins: [
      {
        id: 'acme.tool',
        categories: [],
        source: { kind: 'git', url: 'https://git.example.com/acme/tool.git', ref: 'main' },
        releases: ['2.0.0', '1.0.0'].map((version) => ({
          version,
          commit: 'a'.repeat(40),
          contentHash: 'b'.repeat(64),
          execution: 'data',
          minimumOrca: '1.0.0',
          images: { cover }
        }))
      }
    ]
  })
  const source = {
    id: '0'.repeat(32),
    source: { kind: 'git' as const, url: 'https://git.example.com/acme/catalog.git', ref: 'main' },
    addedAt: 0
  }
  const snapshot = {
    schemaVersion: 2 as const,
    sourceId: source.id,
    source: source.source,
    marketplaceCommit: 'd'.repeat(40),
    fetchedAt: 0,
    marketplace
  }
  const listing = pluginMarketplaceListing({
    source,
    snapshot,
    entry: marketplace.plugins[0]!,
    hostVersion: null,
    blocked: null
  })!

  const shown = pluginViewListing(listing)

  expect(shown.images?.cover?.alt).toBe('Cover')
  expect(shown.releases?.map((release) => release.images)).toEqual([undefined, undefined])
  expect(shown.release).toBe(shown.releases?.[0])
  expect(serialize(shown).byteLength).toBeLessThan(serialize(listing).byteLength)
  expect(listing.releases?.[0]?.images?.cover).toEqual(cover)
})
