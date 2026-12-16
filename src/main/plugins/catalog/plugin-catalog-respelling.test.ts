import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginMarketplaceListingSchema } from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginLockfileSchema } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { revokePluginConsent } from '../activation/plugin-enablement'
import { discoverPlugins, isInvalidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { pluginCatalogTakeoverError } from '../installation/plugin-catalog-install-guard'
import { checkoutPluginGitSource } from '../installation/plugin-git-repository'
import type * as PluginGitRepository from '../installation/plugin-git-repository'
import { installPluginFromMarketplace, readPluginLockfile } from '../installation/plugin-install'
import { serializePluginMutation } from '../installation/plugin-mutation-queue'
import { marketplaceInstallMoved } from './plugin-marketplace-install-origin'
import { PluginMarketplaceInstaller } from './plugin-marketplace-installer'
import { PluginMarketplaceService } from './plugin-marketplace-service'
import { PluginMarketplaceStore } from './plugin-marketplace-store'

vi.mock('../installation/plugin-git-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof PluginGitRepository>()),
  checkoutPluginGitSource: vi.fn()
}))

const pluginKey = 'acme.demo'
const CATALOG_URL = 'https://github.com/example/catalog'
const installedSource = {
  kind: 'marketplace' as const,
  marketplace: { url: CATALOG_URL, ref: 'main', resolvedCommit: 'a'.repeat(40) },
  plugin: { url: 'https://github.com/acme/demo.git', ref: 'main' }
}

const registered = (...urls: string[]) => urls.map((url) => ({ source: { url, ref: 'main' } }))

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('plugin catalog re-registered under another URL spelling', () => {
  it('passes the takeover guard, while another repository, host, port or ref is still refused', () => {
    for (const url of [`${CATALOG_URL}.git`, 'git@github.com:example/catalog.git']) {
      const catalog = { url, ref: 'main' }
      expect(pluginCatalogTakeoverError(pluginKey, installedSource, catalog, registered(url))).toBe(
        null
      )
    }
    for (const catalog of [
      { url: 'https://github.com/evil/catalog.git', ref: 'main' },
      { url: 'https://gitlab.com/example/catalog', ref: 'main' },
      { url: 'https://github.com:8443/example/catalog', ref: 'main' },
      { url: 'other@github.com:example/catalog.git', ref: 'main' },
      { url: `${CATALOG_URL}-fork`, ref: 'main' },
      { url: `${CATALOG_URL}.git`, ref: 'release' }
    ]) {
      const error = pluginCatalogTakeoverError(pluginKey, installedSource, catalog, [
        { source: catalog }
      ])
      expect(error).toContain('remove it first')
    }
  })

  it('refuses a respelling in the takeover guard when the repository has more than one spelling', () => {
    const readded = { url: `${CATALOG_URL}.git`, ref: 'main' }
    for (const catalogs of [
      registered(readded.url, 'git@github.com:example/catalog'),
      registered(CATALOG_URL, readded.url)
    ]) {
      expect(pluginCatalogTakeoverError(pluginKey, installedSource, readded, catalogs)).toContain(
        'registered under more than one spelling'
      )
    }
  })

  it('resolves the update source to the re-added spelling, not another owner or ref', async () => {
    const catalogs = await setUp()
    const readded = await catalogs.add(`${CATALOG_URL}.git`, true)
    await catalogs.add('https://github.com/evil/catalog', true)
    await catalogs.add(CATALOG_URL, true, 'release')

    expect(await catalogs.hostUpdateSourceId()).toBe(readded.id)
  })

  it('resolves no update source when the exact spelling is registered but does not list the plugin', async () => {
    const catalogs = await setUp()
    await catalogs.add(CATALOG_URL, false)
    await catalogs.add(`${CATALOG_URL}.git`, true)

    expect(await catalogs.hostUpdateSourceId()).toBe(null)
  })

  it('offers no update when two other spellings are registered, and says so', async () => {
    const catalogs = await setUp()
    await catalogs.add(`${CATALOG_URL}.git`, true)
    await catalogs.add('git@github.com:example/catalog', true)

    expect(await catalogs.hostUpdateSourceId()).toBe(null)
    await expect(catalogs.previewUpdate()).rejects.toThrow(
      'registered under more than one spelling'
    )
  })

  it('moves the lock to the re-added spelling on update, and the next update matches it exactly', async () => {
    const commit = 'c'.repeat(40)
    let version = 0
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ destination }) => {
      await writeFile(
        join(destination, 'orca-plugin.json'),
        JSON.stringify({
          manifestVersion: 1,
          id: 'demo',
          publisher: 'acme',
          name: 'Demo',
          // Why a new version each pass: a same-byte reinstall keeps the prior lock provenance.
          version: `1.0.${version++}`,
          engines: { orca: '>=1.0.0' },
          pluginApi: 1,
          contributes: { panels: [], commands: [], events: [] },
          capabilities: []
        })
      )
      return commit
    })
    const root = await mkdtemp(join(tmpdir(), 'orca-catalog-spelling-install-'))
    roots.push(root)
    const pluginsDir = join(root, 'plugins')
    const install = (url: string, requireInstalled: boolean) =>
      installPluginFromMarketplace({
        pluginsDir,
        hostVersion: '2.0.0',
        expectedPluginKey: pluginKey,
        expectedResolvedCommit: commit,
        marketplace: { url, ref: 'main', resolvedCommit: 'b'.repeat(40) },
        registeredCatalogs: registered(url),
        plugin: installedSource.plugin,
        requireInstalled
      })
    const readdedUrl = `${CATALOG_URL}.git`

    expect((await install(CATALOG_URL, false)).ok).toBe(true)
    for (let pass = 0; pass < 2; pass++) {
      expect((await install(readdedUrl, true)).ok).toBe(true)
      // Why: the next lookup then matches the registered spelling exactly.
      const { source } = (await readPluginLockfile(pluginsDir)).plugins[pluginKey]
      expect(source.kind === 'marketplace' && source.marketplace.url).toBe(readdedUrl)
    }
  })

  it('refuses self-hosted SSH account, path-form, protocol, port, and .git collisions', async () => {
    const selfHostedCatalog = 'alice@git.corp.example:team/catalog'
    const selfHostedPlugin = 'alice@git.corp.example:team/demo'
    const selfHostedInstalled = {
      kind: 'marketplace' as const,
      marketplace: { url: selfHostedCatalog, ref: 'main', resolvedCommit: 'a'.repeat(40) },
      plugin: { url: selfHostedPlugin, ref: 'main' }
    }
    const collidingCatalogUrls = [
      'bob@git.corp.example:team/catalog',
      'alice@git.corp.example:/team/catalog',
      'ssh://alice@git.corp.example/team/catalog',
      'ssh://git.corp.example/team/catalog',
      'alice@git.corp.example:team/catalog.git',
      'https://git.corp.example/team/catalog',
      'ssh://alice@git.corp.example:2222/team/catalog'
    ]
    for (const url of collidingCatalogUrls) {
      const catalog = { url, ref: 'main' }
      expect(
        pluginCatalogTakeoverError(pluginKey, selfHostedInstalled, catalog, [{ source: catalog }])
      ).toContain('remove it first')
    }
    // Same SSH account and path with only hostname case difference still resolves.
    const sameHostCase = { url: 'alice@GIT.CORP.EXAMPLE:team/catalog', ref: 'main' }
    expect(
      pluginCatalogTakeoverError(pluginKey, selfHostedInstalled, sameHostCase, [
        { source: sameHostCase }
      ])
    ).toBe(null)

    const catalogs = await setUp(selfHostedInstalled)
    await catalogs.add('bob@git.corp.example:team/catalog', true)
    expect(await catalogs.hostUpdateSourceId()).toBe(null)

    const lockEntry = pluginLockfileSchema.parse({
      version: 1,
      plugins: {
        [pluginKey]: {
          pluginKey,
          version: '1.0.0',
          source: selfHostedInstalled,
          resolvedCommit: 'e'.repeat(40),
          contentHash: 'f'.repeat(64),
          consentFingerprint: '0'.repeat(64),
          installedAt: 1
        }
      }
    }).plugins[pluginKey]
    for (const url of [
      'bob@git.corp.example:team/demo',
      'alice@git.corp.example:/team/demo',
      'ssh://alice@git.corp.example/team/demo',
      'alice@git.corp.example:team/demo.git',
      'https://git.corp.example/team/demo',
      'ssh://alice@git.corp.example:2222/team/demo'
    ]) {
      expect(marketplaceInstallMoved(lockEntry, { url })).toBe(true)
    }
    expect(marketplaceInstallMoved(lockEntry, { url: 'alice@GIT.CORP.EXAMPLE:team/demo' })).toBe(
      false
    )
  })

  it('revokes consent only for a published move and respects newer decisions on cancellation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-catalog-consent-guard-'))
    roots.push(root)
    const pluginsDir = join(root, 'plugins')
    const store = new PluginMarketplaceStore(join(root, 'plugins-data'))
    const marketplace = new PluginMarketplaceService({
      pluginsDataDir: join(root, 'plugins-data'),
      store,
      hostVersion: '2.0.0'
    })
    const initialCatalogUrl = 'alice@git.corp.example:team/catalog'
    const movedCatalogUrl = 'bob@git.corp.example:team/catalog'
    const initialCommit = 'a'.repeat(40)
    const nextCommit = 'c'.repeat(40)
    let checkout = { version: '1.0.0', commit: initialCommit }
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ destination }) => {
      await writeFile(
        join(destination, 'orca-plugin.json'),
        JSON.stringify({
          manifestVersion: 1,
          id: 'demo',
          publisher: 'acme',
          name: 'Demo',
          version: checkout.version,
          engines: { orca: '>=1.0.0' },
          pluginApi: 1,
          contributes: { panels: [], commands: [], events: [] },
          capabilities: []
        })
      )
      return checkout.commit
    })
    expect(
      (
        await installPluginFromMarketplace({
          pluginsDir,
          hostVersion: '2.0.0',
          expectedPluginKey: pluginKey,
          expectedResolvedCommit: initialCommit,
          marketplace: { url: initialCatalogUrl, ref: 'main', resolvedCommit: 'b'.repeat(40) },
          registeredCatalogs: registered(initialCatalogUrl),
          plugin: { url: 'alice@git.corp.example:team/demo', ref: 'main' }
        })
      ).ok
    ).toBe(true)

    const [prior] = await discoverPlugins({ pluginsDir, hostVersion: '2.0.0', devPluginPaths: [] })
    if (!prior || isInvalidDiscoveredPlugin(prior)) {
      throw new Error('missing predecessor')
    }
    let settings = getDefaultSettings(root)
    settings.pluginConsents = { [pluginKey]: prior.consentFingerprint }
    let active = true
    const installer = new PluginMarketplaceInstaller({
      marketplace,
      userDataPath: root,
      hostVersion: '2.0.0',
      revokeConsent: (key) =>
        revokePluginConsent({
          pluginKey: key,
          store: {
            getSettings: () => settings,
            updateSettings: (updates) => {
              settings = { ...settings, ...updates }
              return settings
            }
          },
          pluginService: {
            findValidPlugin: () => prior,
            // An uninstall may hold the service queue while waiting for the install queue.
            reconcileActivationState: () =>
              serializePluginMutation(pluginsDir, async () => {
                active = settings.pluginConsents[pluginKey] === prior.consentFingerprint
              })
          }
        })
    })
    const movedPreview = async (url: string) => {
      const source = await store.addSource({ kind: 'git', url, ref: 'main' })
      const marketplaceCommit = 'e'.repeat(40)
      await store.writeSnapshot({
        source,
        marketplaceCommit,
        marketplace: pluginMarketplaceListingSchema.parse({
          name: 'Catalog',
          owner: 'alice',
          plugins: [
            {
              id: pluginKey,
              categories: [],
              source: { kind: 'git', url: 'bob@git.corp.example:team/demo', ref: 'main' }
            }
          ]
        })
      })
      return {
        marketplaceSourceId: source.id,
        marketplaceCommit,
        pluginKey,
        resolvedCommit: nextCommit
      }
    }

    const takeoverResult = await installer.install(await movedPreview(movedCatalogUrl))
    expect(takeoverResult.ok).toBe(false)
    expect(settings.pluginConsents[pluginKey]).toBe(prior.consentFingerprint)

    const preview = await movedPreview(initialCatalogUrl)
    const commitMismatch = await installer.install(preview)
    expect(commitMismatch.ok).toBe(false)
    expect(settings.pluginConsents[pluginKey]).toBe(prior.consentFingerprint)

    checkout = { version: '1.0.1', commit: nextCommit }
    const canceled = await installer.install(preview, {
      stillAllowed: () => pluginKey in settings.pluginConsents
    })
    expect(canceled.ok).toBe(false)
    expect((await readPluginLockfile(pluginsDir)).plugins[pluginKey].contentHash).toBe(
      prior.contentHash
    )
    expect(settings.pluginConsents[pluginKey]).toBe(prior.consentFingerprint)
    expect(active).toBe(true)

    const declined = await installer.install(preview, {
      stillAllowed: () => {
        if (pluginKey in settings.pluginConsents) {
          return true
        }
        settings.pluginConsents = {}
        return false
      }
    })
    expect(declined.ok).toBe(false)
    expect(settings.pluginConsents).toEqual({})
    expect(active).toBe(false)

    settings.pluginConsents = { [pluginKey]: prior.consentFingerprint }
    active = true
    const succeeded = await installer.install(preview)
    expect(succeeded).toMatchObject({ ok: true, repositoryMoved: true })
    expect(settings.pluginConsents).toEqual({})
    expect(active).toBe(false)
  })
})

async function setUp(installed: typeof installedSource = installedSource): Promise<{
  add: (url: string, listsPlugin: boolean, ref?: string) => Promise<{ id: string }>
  hostUpdateSourceId: () => Promise<string | null>
  previewUpdate: () => Promise<unknown>
}> {
  const root = await mkdtemp(join(tmpdir(), 'orca-catalog-spelling-'))
  roots.push(root)
  const store = new PluginMarketplaceStore(join(root, 'plugins-data'))
  const marketplace = new PluginMarketplaceService({
    pluginsDataDir: join(root, 'plugins-data'),
    store,
    hostVersion: '2.0.0'
  })
  const installer = new PluginMarketplaceInstaller({
    marketplace,
    userDataPath: root,
    hostVersion: '2.0.0',
    revokeConsent: () => null
  })
  const lock = pluginLockfileSchema.parse({
    version: 1,
    plugins: {
      [pluginKey]: {
        pluginKey,
        version: '1.0.0',
        source: installed,
        resolvedCommit: 'e'.repeat(40),
        contentHash: 'f'.repeat(64),
        consentFingerprint: '0'.repeat(64),
        installedAt: 1
      }
    }
  })
  // Why: a lock entry with no installed tree on disk is dropped by lockfile recovery.
  vi.spyOn(installer, 'readInstallLockfile').mockResolvedValue(lock)
  return {
    add: async (url, listsPlugin, ref = 'main') => {
      const source = await store.addSource({ kind: 'git', url, ref })
      await store.writeSnapshot({
        source,
        marketplaceCommit: 'b'.repeat(40),
        marketplace: pluginMarketplaceListingSchema.parse({
          name: 'Example',
          owner: 'example',
          plugins: listsPlugin
            ? [
                {
                  id: pluginKey,
                  categories: [],
                  source: { kind: 'git', url: installed.plugin.url, ref: 'main' },
                  releases: [
                    {
                      version: '2.0.0',
                      commit: 'c'.repeat(40),
                      contentHash: 'd'.repeat(64),
                      execution: 'data',
                      minimumOrca: '1.0.0'
                    }
                  ]
                }
              ]
            : []
        })
      })
      return source
    },
    hostUpdateSourceId: async () =>
      (await installer.findInstalledUpdateListing(pluginKey, lock))?.listing.marketplaceSourceId ??
      null,
    previewUpdate: () => installer.previewInstalledUpdate(pluginKey)
  }
}
