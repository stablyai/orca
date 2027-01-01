import type { PluginStartupState } from './plugin-startup-state'
import type { CatalogImageLoader } from '../../plugins/catalog/plugin-catalog-image-on-demand'
import type { PluginImageCache } from '../../plugins/media/plugin-image-cache'

export function createLazyPluginImageHandler(
  core: PluginStartupState,
  pluginImageCache: PluginImageCache
): (request: Request) => Promise<Response> {
  let pluginImageHandler: ((request: Request) => Promise<Response>) | null = null
  let catalogImages: CatalogImageLoader | null = null
  return async (request) => {
    if (!pluginImageHandler) {
      const { createPluginImageRequestHandler } =
        await import('../../plugins/media/plugin-image-protocol')
      pluginImageHandler = createPluginImageRequestHandler({
        cache: pluginImageCache,
        loadCatalogImage: async (sha256) => {
          // Why only a loaded service: catalog images are shown by the marketplace, which loads it.
          const marketplace = core.pluginMarketplaceService
          if (!marketplace) {
            return null
          }
          const { CatalogImageLoader } =
            await import('../../plugins/catalog/plugin-catalog-image-on-demand')
          // Why after the import: concurrent first misses must share one loader and its queues.
          catalogImages ??= new CatalogImageLoader(pluginImageCache)
          return catalogImages.loadListed(await marketplace.listCachedSnapshots(), sha256)
        },
        findValidPlugin: (pluginKey) => core.pluginService?.findValidPlugin(pluginKey) ?? null,
        findApprovedPlugin: (pluginKey) =>
          core.pluginService?.findApprovedPlugin(pluginKey, true) ?? null
      })
    }
    return pluginImageHandler(request)
  }
}
