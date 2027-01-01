import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginMarketplaceListingSchema } from '#shared/plugins/catalog/plugin-marketplace'
import { pluginLockfileSchema } from '#shared/plugins/installation/plugin-install-lockfile'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { pluginCatalogTakeoverError } from '../installation/plugin-catalog-install-guard'
import { checkoutPluginGitSource } from '../installation/plugin-git-repository'
import type * as PluginGitRepository from '../installation/plugin-git-repository'
import { installPluginFromMarketplace } from '../installation/plugin-install'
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
    for (const catalog of [
      { url: `${CATALOG_URL}.git`, ref: 'main' },
      { url: 'git@github.com:example/catalog.git', ref: 'main' },
      { url: CATALOG_URL, ref: 'refs/heads/main' }
    ]) {
      expect(
        pluginCatalogTakeoverError(pluginKey, installedSource, catalog, [{ source: catalog }])
      ).toBe(null)
    }
    for (const catalog of [
      { url: 'https://github.com/evil/catalog.git', ref: 'main' },
      { url: 'https://gitlab.com/example/catalog', ref: 'main' },
      { url: 'https://github.com:8443/example/catalog', ref: 'main' },
      { url: 'other@github.com:example/catalog.git', ref: 'main' },
      { url: `${CATALOG_URL}-fork`, ref: 'main' },
      { url: `${CATALOG_URL}.git`, ref: 'release' },
      { url: CATALOG_URL, ref: 'refs/tags/main' }
    ]) {
      const error = pluginCatalogTakeoverError(pluginKey, installedSource, catalog, [
        { source: catalog }
      ])
      expect(error).toContain('remove it first')
    }
  })

  it('resolves the update source to the re-added spelling, not another owner or ref', async () => {
    const catalogs = await setUp()
    const readded = await catalogs.add(`${CATALOG_URL}.git`, true)
    await catalogs.add('https://github.com/evil/catalog', true)
    await catalogs.add(CATALOG_URL, true, 'release')

    expect(await catalogs.hostUpdateSourceId()).toBe(readded.id)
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

    const gitLockEntry = pluginLockfileSchema.parse({
      version: 1,
      plugins: {
        [pluginKey]: {
          pluginKey,
          version: '1.0.0',
          source: { kind: 'git', url: 'https://github.com/acme/demo.git', ref: 'main' },
          resolvedCommit: 'e'.repeat(40),
          contentHash: 'f'.repeat(64),
          consentFingerprint: '0'.repeat(64),
          installedAt: 1
        }
      }
    }).plugins[pluginKey]
    expect(marketplaceInstallMoved(gitLockEntry, { url: 'https://github.com/acme/demo.git' })).toBe(
      false
    )
    expect(
      marketplaceInstallMoved(gitLockEntry, { url: 'https://github.com/other/demo.git' })
    ).toBe(true)

    const localLockEntry = pluginLockfileSchema.parse({
      version: 1,
      plugins: {
        [pluginKey]: {
          pluginKey,
          version: '1.0.0',
          source: { kind: 'local-path', path: '/tmp/acme-demo' },
          resolvedCommit: 'e'.repeat(40),
          contentHash: 'f'.repeat(64),
          consentFingerprint: '0'.repeat(64),
          installedAt: 1
        }
      }
    }).plugins[pluginKey]
    expect(
      marketplaceInstallMoved(localLockEntry, { url: 'https://github.com/acme/demo.git' })
    ).toBe(true)
  })

  it('does not revoke consent when a moved self-hosted Git replacement is rejected by guards or checkout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-catalog-consent-guard-'))
    roots.push(root)
    const pluginsDir = join(root, 'plugins')
    const store = new PluginMarketplaceStore(join(root, 'plugins-data'))
    const marketplace = new PluginMarketplaceService({
      pluginsDataDir: join(root, 'plugins-data'),
      store,
      hostVersion: '2.0.0'
    })
    // Why the queue: applying the revoke waits on the plugin service queue, which an uninstall
    // holds while it waits for the install queue, so it would hang if run inside that queue.
    const applyRevokedConsent = vi.fn(() => serializePluginMutation(pluginsDir, async () => {}))
    const revokeConsent = vi.fn((_pluginKey: string) => applyRevokedConsent)
    const installer = new PluginMarketplaceInstaller({
      marketplace,
      userDataPath: root,
      hostVersion: '2.0.0',
      revokeConsent
    })
    const initialCatalogUrl = 'alice@git.corp.example:team/catalog'
    const movedCatalogUrl = 'bob@git.corp.example:team/catalog'
    const movedPlugin = { kind: 'git' as const, url: 'bob@git.corp.example:team/demo', ref: 'main' }
    const initialCommit = 'a'.repeat(40)
    const nextCommit = 'c'.repeat(40)
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ destination }) => {
      await writeFile(
        join(destination, 'orca-plugin.json'),
        JSON.stringify({
          manifestVersion: 1,
          id: 'demo',
          publisher: 'acme',
          name: 'Demo',
          version: '1.0.0',
          engines: { orca: '>=1.0.0' },
          pluginApi: 1,
          contributes: { panels: [], commands: [], events: [] },
          capabilities: []
        })
      )
      return initialCommit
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

    const movedCatalog = await store.addSource({ kind: 'git', url: movedCatalogUrl, ref: 'main' })
    await store.writeSnapshot({
      source: movedCatalog,
      marketplaceCommit: 'd'.repeat(40),
      marketplace: pluginMarketplaceListingSchema.parse({
        name: 'Moved',
        owner: 'bob',
        plugins: [
          {
            id: pluginKey,
            categories: [],
            source: movedPlugin
          }
        ]
      })
    })

    // 1. Rejected by takeover guard: consent must stay intact.
    const takeoverResult = await installer.install({
      marketplaceSourceId: movedCatalog.id,
      marketplaceCommit: 'd'.repeat(40),
      pluginKey,
      resolvedCommit: nextCommit,
      source: movedPlugin
    })
    expect(takeoverResult.ok).toBe(false)
    expect(revokeConsent).not.toHaveBeenCalled()

    // 2. Same catalog, moved plugin repo, rejected by expectedResolvedCommit mismatch: consent stays intact.
    const sameCatalog = await store.addSource({ kind: 'git', url: initialCatalogUrl, ref: 'main' })
    await store.writeSnapshot({
      source: sameCatalog,
      marketplaceCommit: 'e'.repeat(40),
      marketplace: pluginMarketplaceListingSchema.parse({
        name: 'Same',
        owner: 'alice',
        plugins: [
          {
            id: pluginKey,
            categories: [],
            source: movedPlugin
          }
        ]
      })
    })
    const commitMismatch = await installer.install({
      marketplaceSourceId: sameCatalog.id,
      marketplaceCommit: 'e'.repeat(40),
      pluginKey,
      resolvedCommit: nextCommit,
      source: movedPlugin
    })
    expect(commitMismatch.ok).toBe(false)
    expect(revokeConsent).not.toHaveBeenCalled()

    // 3. Same catalog, moved plugin repo, checkout matches and succeeds: consent is revoked before publish.
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ destination }) => {
      await writeFile(
        join(destination, 'orca-plugin.json'),
        JSON.stringify({
          manifestVersion: 1,
          id: 'demo',
          publisher: 'acme',
          name: 'Demo',
          version: '1.0.1',
          engines: { orca: '>=1.0.0' },
          pluginApi: 1,
          contributes: { panels: [], commands: [], events: [] },
          capabilities: []
        })
      )
      return nextCommit
    })
    const succeeded = await installer.install({
      marketplaceSourceId: sameCatalog.id,
      marketplaceCommit: 'e'.repeat(40),
      pluginKey,
      resolvedCommit: nextCommit,
      source: movedPlugin
    })
    expect(succeeded).toMatchObject({ ok: true, repositoryMoved: true })
    expect(revokeConsent).toHaveBeenCalledTimes(1)
    expect(revokeConsent).toHaveBeenCalledWith(pluginKey)
    expect(applyRevokedConsent).toHaveBeenCalledTimes(1)
  })

  it('installs a preview after an unrelated catalog commit, but not another repository or release', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-catalog-newer-commit-'))
    roots.push(root)
    const manifest = JSON.stringify({
      manifestVersion: 2,
      id: 'demo',
      publisher: 'acme',
      name: 'Demo',
      version: '2.0.0',
      execution: 'data',
      license: 'MIT',
      engines: { orca: '>=1.0.0' },
      capabilities: [],
      contributes: {}
    })
    vi.mocked(checkoutPluginGitSource).mockImplementation(async ({ destination, ref }) => {
      await writeFile(join(destination, 'orca-plugin.json'), manifest)
      return ref
    })
    const tree = await mkdtemp(join(root, 'tree-'))
    await writeFile(join(tree, 'orca-plugin.json'), manifest)
    const hashed = await hashPluginTree(tree)
    if (!hashed.ok) {
      throw new Error(hashed.error)
    }
    const store = new PluginMarketplaceStore(join(root, 'plugins-data'))
    const installer = new PluginMarketplaceInstaller({
      marketplace: new PluginMarketplaceService({
        pluginsDataDir: join(root, 'plugins-data'),
        store,
        hostVersion: '2.0.0'
      }),
      userDataPath: root,
      hostVersion: '2.0.0',
      revokeConsent: () => async () => undefined
    })
    const source = await store.addSource({ kind: 'git', url: CATALOG_URL, ref: 'main' })
    const pinned = 'c'.repeat(40)
    const publish = (catalogCommit: string, url: string, commit: string | null) =>
      store.writeSnapshot({
        source,
        marketplaceCommit: catalogCommit.repeat(40),
        marketplace: pluginMarketplaceListingSchema.parse({
          name: 'Example',
          owner: 'example',
          plugins: [
            {
              id: pluginKey,
              categories: [],
              source: { kind: 'git', url, ref: 'main' },
              ...(commit
                ? {
                    releases: [
                      {
                        version: '2.0.0',
                        commit,
                        contentHash: hashed.hash,
                        execution: 'data',
                        minimumOrca: '1.0.0'
                      }
                    ]
                  }
                : {})
            }
          ]
        })
      })
    const { url } = installedSource.plugin
    await publish('1', url, pinned)
    const preview = await installer.preview(source.id, pluginKey)

    for (const [catalogCommit, listedUrl, commit] of [
      ['2', 'https://github.com/evil/demo.git', pinned],
      ['3', url, 'd'.repeat(40)],
      ['4', url, null]
    ] as const) {
      await publish(catalogCommit, listedUrl, commit)
      expect(await installer.install(preview)).toEqual({
        ok: false,
        error: 'marketplace changed after preview; review the plugin again'
      })
    }

    await publish('5', url, pinned)
    expect(await installer.install(preview)).toMatchObject({ ok: true, resolvedCommit: pinned })
    expect((await installer.readInstallLockfile()).plugins[pluginKey]?.source).toMatchObject({
      marketplace: { resolvedCommit: '5'.repeat(40) }
    })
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
    revokeConsent: () => async () => undefined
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
