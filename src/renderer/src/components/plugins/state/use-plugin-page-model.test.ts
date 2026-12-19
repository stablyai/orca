// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing
} from '../../../../../preload/api/plugins/plugin-host-api'
import { parsePluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { useAppStore } from '@/store'
import {
  pluginListEntryFromInstalled,
  pluginListEntryFromListing,
  type PluginListEntry
} from '../list/plugin-list-entries'
import { conflictingPluginShortcuts } from '../presentation/plugin-keybinding-conflicts'
import type { PluginPagePreview } from './use-plugin-catalog'
import { usePluginPageModel, type PluginPageShortcut } from './use-plugin-page-model'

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

function previewOf(
  listing: PluginMarketplaceHostListing,
  contributes: Record<string, unknown> = {}
): PluginMarketplaceHostInstallPreview {
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    execution: listing.release!.execution,
    id: 'test-runner',
    name: 'Test Runner',
    publisher: 'example',
    version: listing.release!.version,
    engines: { orca: '>=1.4.245' },
    contributes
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
    useAppStore.setState({ keybindings: {} })
  })

  it('rereads the catalog and moves to the newer release when only the preview saw it', async () => {
    const fetchPreview = vi.fn(fetchNewest())
    let rerenderWith: (entry: PluginListEntry) => void = () => undefined
    const reloadCatalog = vi.fn(async () => {
      rerenderWith(newerEntry)
      return [newer]
    })
    const view = renderHook(
      ({ entry }: Props) =>
        usePluginPageModel({ entry, fetchPreview, refreshing: false, reloadCatalog }),
      { initialProps: { entry: olderEntry } }
    )
    rerenderWith = (entry) => view.rerender({ entry })
    await act(async () => {})
    expect(view.result.current.stale).toBe(true)

    await act(async () => view.result.current.showNewer())

    expect(reloadCatalog).toHaveBeenCalledTimes(1)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c2')
    expect(view.result.current.stale).toBe(false)
    expect(view.result.current.rereadFailed).toBe(false)
  })

  it('is busy while rereading and says so when the reread brings nothing newer', async () => {
    const fetchPreview = vi.fn(fetchNewest())
    let finish: (listings: PluginMarketplaceHostListing[]) => void = () => undefined
    const reloadCatalog = vi.fn(
      () =>
        new Promise<PluginMarketplaceHostListing[]>((resolve) => {
          finish = resolve
        })
    )
    const view = renderHook(() =>
      usePluginPageModel({ entry: olderEntry, fetchPreview, refreshing: false, reloadCatalog })
    )
    await act(async () => {})

    act(() => view.result.current.showNewer())
    expect(view.result.current.rereading).toBe(true)

    await act(async () => finish([older]))

    expect(view.result.current.rereading).toBe(false)
    expect(view.result.current.rereadFailed).toBe(true)
    expect(view.result.current.entry.listing?.marketplaceCommit).toBe('c1')
  })
})

const runActionId = pluginCommandKeybindingActionId('example.test-runner', 'run')
const DECLARATIVE_COMMAND = [{ id: 'run', title: 'Run tests', action: 'view.tasks' }]

function declarativeListing(): PluginMarketplaceHostListing {
  return {
    ...listingAt('c1', 'a'.repeat(40)),
    release: { ...listingAt('c1', 'a'.repeat(40)).release!, execution: 'declarative' }
  }
}

function installedEntry(
  keybindings: PluginHostListEntry['commands'][number]['keybindings']
): PluginListEntry {
  const plugin: PluginHostListEntry = {
    pluginKey: 'example.test-runner',
    consentFingerprint: 'f',
    name: 'Test Runner',
    version: '1.0.0',
    publisher: 'example',
    description: 'Runs tests.',
    status: 'disabled',
    execution: 'declarative',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [
      {
        id: 'run',
        title: 'Run tests',
        context: 'global',
        handler: { type: 'built-in', action: 'view.tasks' },
        keybindings
      }
    ],
    hasWorker: false,
    restarts: 0
  }
  return pluginListEntryFromInstalled(plugin)
}

/** Consent must name the room shortcut a saved override would take over. */
function expectRoomConflict(shortcuts: readonly PluginPageShortcut[] | null): void {
  const conflicts = conflictingPluginShortcuts(
    shortcuts ?? [],
    'darwin',
    useAppStore.getState().keybindings,
    []
  )
  expect(conflicts).toEqual([
    {
      key: 'Mod+Alt+N',
      command: 'Run tests',
      replaced: expect.arrayContaining(['New thread in bot group room'])
    }
  ])
}

describe('usePluginPageModel shortcuts', () => {
  afterEach(() => {
    cleanup()
    useAppStore.setState({ keybindings: {} })
  })

  it('includes a saved override for an installed command with no declared chord', () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { plugins: { getInstalledManifest: async () => null } }
    })
    useAppStore.setState({ keybindings: { [runActionId]: ['Mod+Alt+N'] } })
    const view = renderHook(() =>
      usePluginPageModel({
        entry: installedEntry([]),
        fetchPreview: async () => ({ ok: false }),
        refreshing: false,
        reloadCatalog: async () => null
      })
    )
    expect(view.result.current.shortcuts).toEqual([
      { key: 'Mod+Alt+N', command: 'Run tests', actionId: runActionId }
    ])
    expectRoomConflict(view.result.current.shortcuts)
  })

  it('includes a saved override for a preview command with no declared chord', async () => {
    const listing = declarativeListing()
    const entry = pluginListEntryFromListing(listing)
    useAppStore.setState({ keybindings: { [runActionId]: ['Mod+Alt+N'] } })
    const fetchPreview = async (): Promise<PluginPagePreview> => ({
      ok: true,
      preview: previewOf(listing, { commands: DECLARATIVE_COMMAND, keybindings: [] })
    })
    const view = renderHook(() =>
      usePluginPageModel({
        entry,
        fetchPreview,
        refreshing: false,
        reloadCatalog: async () => null
      })
    )
    await act(async () => {})
    expect(view.result.current.shortcuts).toEqual([
      { key: 'Mod+Alt+N', command: 'Run tests', actionId: runActionId }
    ])
    expectRoomConflict(view.result.current.shortcuts)
  })

  it('keeps a command unbound with an empty override or no override at all', () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { plugins: { getInstalledManifest: async () => null } }
    })
    useAppStore.setState({ keybindings: { [runActionId]: [] } })
    const empty = renderHook(() =>
      usePluginPageModel({
        entry: installedEntry([]),
        fetchPreview: async () => ({ ok: false }),
        refreshing: false,
        reloadCatalog: async () => null
      })
    )
    expect(empty.result.current.shortcuts).toEqual([])
    empty.unmount()

    useAppStore.setState({ keybindings: {} })
    const none = renderHook(() =>
      usePluginPageModel({
        entry: installedEntry([]),
        fetchPreview: async () => ({ ok: false }),
        refreshing: false,
        reloadCatalog: async () => null
      })
    )
    expect(none.result.current.shortcuts).toEqual([])
    expect(
      conflictingPluginShortcuts(none.result.current.shortcuts ?? [], 'darwin', {}, [])
    ).toEqual([])
  })

  it('lets a saved override replace a declared chord without duplicating it', () => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { plugins: { getInstalledManifest: async () => null } }
    })
    useAppStore.setState({
      keybindings: { [runActionId]: ['Mod+Alt+N', 'Mod+Alt+N'] }
    })
    const view = renderHook(() =>
      usePluginPageModel({
        entry: installedEntry([{ key: 'Mod+Shift+P', when: 'global' }]),
        fetchPreview: async () => ({ ok: false }),
        refreshing: false,
        reloadCatalog: async () => null
      })
    )
    expect(view.result.current.shortcuts).toEqual([
      { key: 'Mod+Alt+N', command: 'Run tests', actionId: runActionId }
    ])
  })
})
