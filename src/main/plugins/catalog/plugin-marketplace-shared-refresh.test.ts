import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginCatalogReleaseCompatibilityError } from '../../../shared/plugins/manifest/plugin-manifest-compatibility'
import type {
  PluginMarketplaceListing,
  PluginMarketplaceSourceState
} from './plugin-marketplace-projection'
import {
  refreshInstalledPluginCatalog,
  sharedSourceRefresh
} from './plugin-marketplace-shared-refresh'

function stateFor(id: string, call: number): PluginMarketplaceSourceState {
  return {
    id,
    source: { kind: 'git', url: `https://example.com/${id}.git`, ref: 'main' },
    addedAt: call,
    marketplace: null,
    stale: false,
    official: false
  }
}

describe('sharedSourceRefresh', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reuses a refresh within the window and evicts expired entries automatically', async () => {
    vi.useFakeTimers()
    let calls = 0
    const shared = sharedSourceRefresh(async (id) => stateFor(id, ++calls))

    const first = await shared('src-a', 0)
    const reused = await shared('src-a', 5_000)
    expect(reused).toBe(first)
    expect(calls).toBe(1)

    // Timer eviction clears the entry after the window even with no further calls.
    vi.advanceTimersByTime(10_000)
    const afterTimer = await shared('src-a', 5_000)
    expect(afterTimer).not.toBe(first)
    expect(calls).toBe(2)

    // Explicit timestamp progression also evicts expired entries.
    const afterWindow = await shared('src-a', 15_000)
    expect(afterWindow).not.toBe(afterTimer)
    expect(calls).toBe(3)
  })

  it('evicts a removed source immediately via evict()', async () => {
    let calls = 0
    const shared = sharedSourceRefresh(async (id) => stateFor(id, ++calls))

    const first = await shared('src-a', 0)
    shared.evict('src-a')

    const second = await shared('src-a', 1_000)
    expect(second).not.toBe(first)
    expect(calls).toBe(2)
  })

  it('keeps an in-flight refresh shared past the reuse window and starts TTL on completion', async () => {
    vi.useFakeTimers()
    let calls = 0
    let settle!: (state: PluginMarketplaceSourceState) => void
    const shared = sharedSourceRefresh(
      (id) =>
        new Promise<PluginMarketplaceSourceState>((resolve) => {
          calls += 1
          settle = resolve
          if (calls > 1) {
            resolve(stateFor(id, calls))
          }
        })
    )

    const first = shared('src-a', 0)
    vi.advanceTimersByTime(15_000)
    const duringInFlight = shared('src-a', 15_000)
    expect(duringInFlight).toBe(first)
    expect(calls).toBe(1)

    const resolved = stateFor('src-a', 1)
    settle(resolved)
    await expect(first).resolves.toBe(resolved)

    vi.advanceTimersByTime(5_000)
    expect(await shared('src-a', 5_000)).toBe(resolved)
    expect(calls).toBe(1)

    vi.advanceTimersByTime(5_000)
    expect(await shared('src-a', 5_000)).not.toBe(resolved)
    expect(calls).toBe(2)
  })
})

describe('refreshInstalledPluginCatalog', () => {
  const pluginKey = 'acme.viewer'
  const catalog = { kind: 'git' as const, url: 'https://example.com/catalog.git', ref: 'main' }
  const plugin = { kind: 'git' as const, url: 'https://example.com/viewer.git', ref: 'main' }

  function setup(options: {
    offered?: { version: string; minimumOrca: string } | 'no-listing'
    lookupFails?: boolean
    cached?: boolean
  }) {
    let settle!: () => void
    const refreshSourceShared = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve
        })
    )
    const findPlugin = vi.fn(async (): Promise<PluginMarketplaceListing | null> => {
      if (options.lookupFails) {
        throw new Error('marketplace snapshot is invalid')
      }
      const offered = options.offered
      if (offered === 'no-listing') {
        return null
      }
      return {
        marketplaceSourceId: 'src-a',
        marketplaceUrl: catalog.url,
        marketplaceName: 'Catalog',
        marketplaceOwner: 'acme',
        marketplaceCommit: 'a'.repeat(40),
        pluginKey,
        source: plugin,
        categories: [],
        official: false,
        bundled: false,
        ...(offered
          ? {
              release: {
                ...offered,
                commit: 'b'.repeat(40),
                contentHash: 'c'.repeat(64),
                execution: 'data'
              }
            }
          : {})
      }
    })
    const services: Parameters<typeof refreshInstalledPluginCatalog>[0] = {
      installer: {
        readInstallLockfile: async () => ({
          version: 1,
          plugins: {
            [pluginKey]: {
              pluginKey,
              version: '1.0.0',
              source: {
                kind: 'marketplace',
                marketplace: { url: catalog.url, ref: catalog.ref, resolvedCommit: 'a'.repeat(40) },
                plugin
              },
              resolvedCommit: 'b'.repeat(40),
              contentHash: 'd'.repeat(64),
              consentFingerprint: 'fingerprint',
              installedAt: 0
            }
          }
        }),
        releaseCompatibilityError: (listing) =>
          listing.release ? pluginCatalogReleaseCompatibilityError(listing.release, '1.4.0') : null
      },
      marketplace: {
        listSources: async () => [
          {
            ...stateFor('src-a', 0),
            source: catalog,
            marketplace:
              options.cached === false
                ? null
                : { name: 'Catalog', owner: 'acme', resolvedCommit: 'a'.repeat(40), fetchedAt: 0 }
          }
        ],
        findPlugin,
        refreshSourceShared
      }
    }
    return { services, findPlugin, refreshSourceShared, settle: () => settle() }
  }

  it('previews a cached newer release this Orca can install without fetching', async () => {
    const { services, refreshSourceShared } = setup({
      offered: { version: '1.1.0', minimumOrca: '1.0.0' }
    })
    await refreshInstalledPluginCatalog(services, pluginKey, 50)
    expect(refreshSourceShared).not.toHaveBeenCalled()
  })

  it.each<[string, Parameters<typeof setup>[0]]>([
    ['no cached listing', { offered: 'no-listing' }],
    ['an unreadable cached listing', { lookupFails: true }],
    [
      'a newer release needing a newer Orca',
      { offered: { version: '1.1.0', minimumOrca: '9.0.0' } }
    ],
    ['an older cached release', { offered: { version: '0.9.0', minimumOrca: '1.0.0' } }],
    ['a non-semver cached release', { offered: { version: 'nightly', minimumOrca: '1.0.0' } }],
    ['no cached catalog', { cached: false }]
  ])('waits on the catalog refresh with %s', async (_name, options) => {
    const { services, findPlugin, refreshSourceShared, settle } = setup(options)
    let done = false
    const pending = refreshInstalledPluginCatalog(services, pluginKey).then(() => {
      done = true
    })
    await vi.waitFor(() => expect(refreshSourceShared).toHaveBeenCalledWith('src-a'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(done).toBe(false)
    settle()
    await pending
    expect(findPlugin).toHaveBeenCalledTimes(options.cached === false ? 0 : 1)
  })
})
