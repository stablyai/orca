import { PluginMarketplaceTeamPolicy } from '../../plugins/catalog/plugin-marketplace-team-policy'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { join } from 'node:path'
import { protocol } from 'electron'
import { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import { PluginCatalogImageOnDemand } from '../../plugins/media/plugin-catalog-image-on-demand'
import type { PluginImageProtocolDependencies } from '../../plugins/media/plugin-image-protocol'
import { PLUGIN_IMAGE_SCHEME } from '../../../shared/plugins/images/plugin-image-url'
import { PluginMarketplaceStore } from '../../plugins/catalog/plugin-marketplace-store'
import { PluginCatalogRepositoryStore } from '../../plugins/catalog/plugin-catalog-repository'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'

export function createMainProcessPluginImages(
  options: Pick<PluginImageProtocolDependencies, 'findValidPlugin' | 'findApprovedPlugin'> & {
    userDataPath: string
  }
) {
  const pluginsDataDir = getPluginsDataDir(options.userDataPath)
  const imageCache = new PluginImageCache(join(pluginsDataDir, 'image-cache'))
  const store = new PluginMarketplaceStore(pluginsDataDir)
  const repositories = new PluginCatalogRepositoryStore(pluginsDataDir)
  const images = new PluginCatalogImageOnDemand({
    cache: imageCache,
    store,
    repositories,
    policy: new PluginMarketplaceTeamPolicy(getActiveTeamCapabilities),
    prefetch: true
  })
  // Why lazy: the request handler module is only needed once a plugin image is first requested.
  let handler: ((request: Request) => Promise<Response>) | null = null
  protocol.handle(PLUGIN_IMAGE_SCHEME, async (request) => {
    if (!handler) {
      const { createPluginImageRequestHandler } =
        await import('../../plugins/media/plugin-image-protocol')
      handler = createPluginImageRequestHandler({
        cache: imageCache,
        readCatalogImage: (reference, signal) => images.read(reference, signal),
        findValidPlugin: options.findValidPlugin,
        findApprovedPlugin: options.findApprovedPlugin
      })
    }
    return handler(request)
  })
  return { imageCache, store, repositories }
}
