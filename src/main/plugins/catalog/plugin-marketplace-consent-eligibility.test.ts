import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { COMMUNITY_MARKETPLACE_GIT_SOURCE } from '../../../shared/plugins/catalog/plugin-install-link'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedStateJson
} from '../../persistence/persistence-test-harness'
import { PluginService } from '../plugin-service'
import { applyPluginConsent } from '../activation/plugin-enablement'
import { installStagedPluginTree } from '../installation/plugin-install-staging'
import { PluginMarketplaceStore } from './plugin-marketplace-store'
import { PluginMarketplaceService } from './plugin-marketplace-service'
import { withInstalledMarketplaceEligibility } from './plugin-marketplace-install-eligibility'
import type { PluginMarketplaceFetchResult } from './plugin-marketplace-fetch'

const roots: string[] = []
const services: PluginService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()))
  await closeTestStores()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it.each(['withdrawn', 'unchanged', 'pending community seed'] as const)(
  'checks the installed offer before persisting consent (%s)',
  async (offer) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-catalog-consent-'))
    roots.push(root)
    const catalog = {
      kind: 'git' as const,
      url: 'https://github.com/samples/catalog.git',
      ref: 'main'
    }
    const plugin = { kind: 'git' as const, url: 'https://github.com/samples/demo.git', ref: 'main' }
    const catalogStore = new PluginMarketplaceStore(join(root, 'plugins-data'))
    const source = await catalogStore.addSource(catalog)
    const snapshot = {
      marketplaceCommit: 'c'.repeat(40),
      marketplace: {
        name: 'Samples',
        owner: 'samples',
        plugins: [{ id: 'samples.demo', source: plugin, categories: [] }]
      }
    }
    await catalogStore.writeSnapshot({ source, ...snapshot })
    const pendingCommunity = Promise.withResolvers<PluginMarketplaceFetchResult>()
    const communityStarted = Promise.withResolvers<void>()
    const marketplace = new PluginMarketplaceService({
      pluginsDataDir: join(root, 'plugins-data'),
      store: catalogStore,
      fetcher: async ({ source: requestedSource }) => {
        if (requestedSource.url === COMMUNITY_MARKETPLACE_GIT_SOURCE.url) {
          communityStarted.resolve()
          return pendingCommunity.promise
        }
        return offer === 'withdrawn'
          ? {
              marketplaceCommit: 'd'.repeat(40),
              marketplace: { ...snapshot.marketplace, plugins: [] }
            }
          : snapshot
      }
    })
    const stagingDir = join(root, 'source')
    await mkdir(stagingDir)
    await writeFile(
      join(stagingDir, 'orca-plugin.json'),
      JSON.stringify({
        manifestVersion: 1,
        id: 'demo',
        publisher: 'samples',
        name: 'Demo',
        version: '1.0.0',
        engines: { orca: '>=1.0.0' },
        pluginApi: 1,
        capabilities: [],
        contributes: {
          commands: [{ id: 'demo.open', title: 'Open', action: 'sidebar.left.toggle' }],
          keybindings: [{ command: 'demo.open', key: 'CmdOrCtrl+Shift+9' }]
        }
      })
    )
    const installed = await installStagedPluginTree({
      pluginsDir: join(root, 'plugins'),
      stagingDir,
      hostVersion: '1.4.0',
      source: {
        kind: 'marketplace',
        marketplace: {
          url: catalog.url,
          ref: catalog.ref,
          resolvedCommit: snapshot.marketplaceCommit
        },
        plugin
      },
      resolvedCommit: 'b'.repeat(40),
      identity: { pluginKey: 'samples.demo' }
    })
    if (!installed.ok) {
      throw new Error(installed.error)
    }
    const dataFile = join(root, 'settings.json')
    const store = createSqliteTestStore(Store, { dataFile })
    store.updateSettings({ pluginSystemEnabled: true, pluginConsents: {} })
    const pluginService = new PluginService({
      userDataPath: root,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => store.getSettings().disabledPlugins ?? [],
      getPluginConsents: () => store.getSettings().pluginConsents ?? {},
      getDevPluginPaths: () => [],
      withMarketplaceApproval: (key, write) =>
        withInstalledMarketplaceEligibility(marketplace, root, key, write)
    })
    services.push(pluginService)
    await pluginService.refresh()
    await marketplace.refreshSource(source.id)
    let seed: Promise<void> | undefined
    let seedSettled = false
    let approval: Promise<void> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      if (offer === 'pending community seed') {
        seed = marketplace.seedCommunitySource().finally(() => {
          seedSettled = true
        })
        await communityStarted.promise
      }
      approval = applyPluginConsent({
        store,
        pluginService,
        pluginKey: 'samples.demo',
        reviewedFingerprint: installed.consentFingerprint,
        decision: 'approve'
      })
      await (offer === 'withdrawn'
        ? expect(approval).rejects.toThrow(
            'marketplace changed after preview; review the plugin again'
          )
        : seed
          ? Promise.race([
              approval,
              new Promise<never>((_, reject) => {
                deadline = setTimeout(
                  () => reject(new Error('approval waited for an unrelated community seed')),
                  2_000
                )
              })
            ])
          : approval)
      if (seed) {
        expect(seedSettled).toBe(false)
      }
      await store.flushOrThrow()
      const persisted = JSON.parse(readPersistedStateJson(dataFile))
      expect(persisted.settings.pluginConsents).toEqual(
        offer === 'withdrawn' ? {} : { 'samples.demo': installed.consentFingerprint }
      )
    } finally {
      clearTimeout(deadline)
      pendingCommunity.resolve(snapshot)
      await seed
      await approval?.catch(() => undefined)
    }
  }
)
