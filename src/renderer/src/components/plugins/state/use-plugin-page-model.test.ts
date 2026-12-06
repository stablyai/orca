// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing
} from '../../../../../preload/api/plugins/plugin-host-api'
import { parsePluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import { pluginListEntryFromListing, type PluginListEntry } from '../list/plugin-list-entries'
import type { PluginPagePreview } from './use-plugin-catalog'
import { usePluginPageModel } from './use-plugin-page-model'

function listingAt(catalogCommit: string, releaseCommit: string): PluginMarketplaceHostListing {
  return {
    marketplaceSourceId: 'community',
    marketplaceName: 'Example Catalog',
    marketplaceOwner: 'example',
    marketplaceCommit: catalogCommit,
    pluginKey: 'example.test-runner',
    source: { kind: 'git', url: 'https://example.invalid/catalog.git', ref: 'main' },
    description: 'Runs tests.',
    categories: [],
    official: false,
    bundled: false,
    release: {
      version: releaseCommit === 'a'.repeat(40) ? '1.0.0' : '1.1.0',
      commit: releaseCommit,
      contentHash: releaseCommit.replace(/./g, 'e'),
      execution: 'data',
      minimumOrca: '1.4.245'
    }
  }
}

function previewOf(listing: PluginMarketplaceHostListing): PluginMarketplaceHostInstallPreview {
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    execution: 'data',
    id: 'test-runner',
    name: 'Test Runner',
    publisher: 'example',
    version: listing.release!.version,
    engines: { orca: '>=1.4.245' },
    contributes: {}
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return {
    marketplaceSourceId: listing.marketplaceSourceId,
    marketplaceName: listing.marketplaceName,
    marketplaceOwner: listing.marketplaceOwner,
    marketplaceCommit: listing.marketplaceCommit,
    pluginKey: listing.pluginKey,
    source: listing.source,
    resolvedCommit: listing.release!.commit,
    contentHash: listing.release!.contentHash,
    consentFingerprint: 'f',
    manifest: parsed.manifest,
    official: false,
    bundled: false
  }
}

const older = listingAt('c1', 'a'.repeat(40))
const newer = listingAt('c2', 'b'.repeat(40))
const olderEntry: PluginListEntry = pluginListEntryFromListing(older)
const newerEntry: PluginListEntry = pluginListEntryFromListing(newer)

type Props = { entry: PluginListEntry }

// The host's catalog moved on after the list loaded: the preview always reads the newest release.
function fetchNewest(): (listing: PluginMarketplaceHostListing) => Promise<PluginPagePreview> {
  return async () => ({ ok: true, preview: previewOf(newer) })
}

describe('usePluginPageModel Show newer', () => {
  afterEach(() => {
    cleanup()
  })

  it('reloads the catalog and moves to the newer release when only the preview saw it', async () => {
    const fetchPreview = vi.fn(fetchNewest())
    let rerenderWith: (entry: PluginListEntry) => void = () => undefined
    const reloadCatalog = vi.fn(async () => {
      rerenderWith(newerEntry)
      return true
    })
    const view = renderHook(
      ({ entry }: Props) =>
        usePluginPageModel({ entry, fetchPreview, refreshing: false, reloadCatalog }),
      { initialProps: { entry: olderEntry } }
    )
    rerenderWith = (entry) => view.rerender({ entry })
    await act(async () => {})
    expect(view.result.current.stale).toBe(true)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c1')

    await act(async () => view.result.current.showNewer())

    expect(reloadCatalog).toHaveBeenCalledTimes(1)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c2')
    expect(view.result.current.stale).toBe(false)
    expect(view.result.current.preview?.marketplaceCommit).toBe('c2')
  })

  it('moves to a newer listed release without reloading the catalog', async () => {
    const fetchPreview = vi.fn(
      async (listing: PluginMarketplaceHostListing): Promise<PluginPagePreview> => ({
        ok: true,
        preview: previewOf(listing)
      })
    )
    const reloadCatalog = vi.fn(async () => true)
    const view = renderHook(
      ({ entry }: Props) =>
        usePluginPageModel({ entry, fetchPreview, refreshing: false, reloadCatalog }),
      { initialProps: { entry: olderEntry } }
    )
    await act(async () => {})
    view.rerender({ entry: newerEntry })
    await act(async () => {})
    // Why: the page stays pinned to what it showed until asked.
    expect(view.result.current.stale).toBe(true)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c1')

    await act(async () => view.result.current.showNewer())

    expect(reloadCatalog).not.toHaveBeenCalled()
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c2')
    expect(view.result.current.stale).toBe(false)
  })

  it('says the reload failed and keeps Show newer for another try', async () => {
    const fetchPreview = vi.fn(fetchNewest())
    const reloadCatalog = vi.fn(async () => false)
    const view = renderHook(() =>
      usePluginPageModel({ entry: olderEntry, fetchPreview, refreshing: false, reloadCatalog })
    )
    await act(async () => {})

    await act(async () => view.result.current.showNewer())

    expect(view.result.current.reloadFailed).toBe(true)
    expect(view.result.current.stale).toBe(true)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c1')

    reloadCatalog.mockImplementation(async () => true)
    await act(async () => view.result.current.showNewer())

    expect(reloadCatalog).toHaveBeenCalledTimes(2)
    expect(view.result.current.reloadFailed).toBe(false)
  })

  it('clears an earlier reload failure when it moves to a newer listed release', async () => {
    const fetchPreview = vi.fn(fetchNewest())
    const reloadCatalog = vi.fn(async () => false)
    const view = renderHook(
      ({ entry }: Props) =>
        usePluginPageModel({ entry, fetchPreview, refreshing: false, reloadCatalog }),
      { initialProps: { entry: olderEntry } }
    )
    await act(async () => {})
    await act(async () => view.result.current.showNewer())
    expect(view.result.current.reloadFailed).toBe(true)

    // A later catalog load brings the newer release in on its own.
    view.rerender({ entry: newerEntry })
    await act(async () => view.result.current.showNewer())

    expect(reloadCatalog).toHaveBeenCalledTimes(1)
    expect(view.result.current.reloadFailed).toBe(false)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c2')
  })
})
