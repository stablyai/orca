import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import type { PluginKillListEntry } from '../../../shared/plugins/catalog/plugin-kill-list'
import type { PluginMarketplaceService } from '../../plugins/catalog/plugin-marketplace-service'
import type { PluginMarketplaceInstaller } from '../../plugins/catalog/plugin-marketplace-installer'
import type { PluginMarketplaceStore } from '../../plugins/catalog/plugin-marketplace-store'
import type { PluginCatalogRepositoryStore } from '../../plugins/catalog/plugin-catalog-repository'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'

export type PluginMarketplaceServicesPair = {
  marketplace: PluginMarketplaceService
  installer: PluginMarketplaceInstaller
}

export function createLazyPluginMarketplaceServicesLoader(deps: {
  core: DesktopCore
  store: Store
  pluginsDataDir: string
  userDataPath: string
  hostVersion: string
  imageCache: PluginImageCache
  /** Shared with the catalog image reader, so both see the same snapshots and Git barriers. */
  marketplaceStore?: PluginMarketplaceStore
  repositories?: PluginCatalogRepositoryStore
  getPluginBlock: (key: string) => PluginKillListEntry | null
}): () => Promise<PluginMarketplaceServicesPair> {
  let pending: Promise<PluginMarketplaceServicesPair> | null = null

  const load = (): Promise<PluginMarketplaceServicesPair> => {
    if (deps.core.pluginMarketplaceService && deps.core.pluginMarketplaceInstaller) {
      return Promise.resolve({
        marketplace: deps.core.pluginMarketplaceService,
        installer: deps.core.pluginMarketplaceInstaller
      })
    }
    if (!pending) {
      const loading = Promise.all([
        import('../../plugins/catalog/plugin-marketplace-service'),
        import('../../plugins/catalog/plugin-marketplace-installer'),
        import('../../plugins/activation/plugin-enablement')
      ])
        .then(
          ([
            { PluginMarketplaceService },
            { PluginMarketplaceInstaller },
            { revokePluginConsent }
          ]) => {
            const marketplace = new PluginMarketplaceService({
              store: deps.marketplaceStore,
              repositories: deps.repositories,
              imageCache: deps.imageCache,
              pluginsDataDir: deps.pluginsDataDir,
              getKillListEntry: deps.getPluginBlock,
              hostVersion: deps.hostVersion,
              getTeamCapabilities: getActiveTeamCapabilities
            })
            const installer = new PluginMarketplaceInstaller({
              marketplace,
              userDataPath: deps.userDataPath,
              hostVersion: deps.hostVersion,
              blockedPluginReason: (pluginKey) =>
                deps.core.pluginKillListService?.reason(pluginKey) ?? null,
              imageCache: deps.imageCache,
              revokeConsent: (pluginKey) =>
                revokePluginConsent({
                  store: deps.store,
                  pluginService: deps.core.pluginService,
                  pluginKey
                })
            })
            if (deps.core.ensurePluginMarketplaceServices === load) {
              deps.core.pluginMarketplaceService = marketplace
              deps.core.pluginMarketplaceInstaller = installer
            }
            if (pending === loading) {
              pending = null
            }
            return { marketplace, installer }
          }
        )
        .catch((error) => {
          if (pending === loading) {
            pending = null
          }
          throw error
        })
      pending = loading
    }
    return pending
  }

  return load
}
