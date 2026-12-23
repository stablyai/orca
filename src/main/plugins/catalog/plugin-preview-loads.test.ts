import { expect, it } from 'vitest'
import { PluginImageCache } from '../media/plugin-image-cache'
import { testPluginManifest } from '../plugin-service.test-fixture'
import { PluginPreviewLoads } from './plugin-preview-loads'

function previewFixture() {
  const listing = {
    marketplaceSourceId: 'catalog',
    marketplaceUrl: 'https://example.com/catalog.git',
    marketplaceName: 'Catalog',
    marketplaceOwner: 'samples',
    marketplaceCommit: 'a'.repeat(40),
    pluginKey: 'samples.viewer',
    source: { kind: 'git' as const, url: 'https://example.com/viewer.git', ref: 'main' },
    categories: [],
    official: false,
    bundled: false
  }
  const files = {
    resolvedCommit: 'b'.repeat(40),
    contentHash: 'c'.repeat(64),
    manifest: testPluginManifest({ id: 'viewer' }),
    consentFingerprint: 'd'.repeat(64)
  }
  const pinned = {
    ...listing,
    release: {
      version: '1.0.0',
      commit: files.resolvedCommit,
      contentHash: files.contentHash,
      execution: 'data' as const,
      minimumOrca: '1.0.0'
    }
  }
  return { listing, files, pinned }
}

it('shares concurrent inspections but rechecks moving refs and changed release pins', async () => {
  const loads = new PluginPreviewLoads()
  const { listing, files, pinned } = previewFixture()
  const unavailable = () => Promise.reject(new Error('offline'))
  const first = loads.load(listing, () => Promise.resolve(files))
  await expect(loads.load(listing, unavailable)).resolves.toBe(await first)
  await expect(loads.load(listing, unavailable)).rejects.toThrow('offline')
  await expect(loads.load(pinned, unavailable)).rejects.toThrow('offline')
  const otherVersion = { ...pinned, release: { ...pinned.release, version: '2.0.0' } }
  const loading = loads.load(pinned, () => Promise.resolve(files))
  await expect(loads.load(otherVersion, unavailable)).rejects.toThrow('offline')
  await loading
  await expect(loads.load(otherVersion, unavailable)).rejects.toThrow('offline')
  await expect(loads.load(pinned, unavailable)).resolves.toBe(files)
  const changed = { ...pinned, release: { ...pinned.release, contentHash: 'e'.repeat(64) } }
  await expect(loads.load(changed, unavailable)).rejects.toThrow('offline')
})

it('retries incomplete pinned previews without failing the first request', async () => {
  const { files, pinned } = previewFixture()
  const loads = new PluginPreviewLoads(new PluginImageCache('unused'))
  const manifest = testPluginManifest({
    id: 'viewer',
    manifestVersion: 2,
    execution: 'data',
    pluginApi: undefined,
    engines: { orca: '>=1.4.300' },
    icon: 'icon.png'
  })
  const missing = { ...files, manifest }
  const recovered = { ...missing, images: { icon: { url: 'icon.png', alt: 'viewer' } } }
  await expect(loads.load(pinned, async () => missing)).resolves.toBe(missing)
  await expect(loads.load(pinned, async () => recovered)).resolves.toBe(recovered)
})
