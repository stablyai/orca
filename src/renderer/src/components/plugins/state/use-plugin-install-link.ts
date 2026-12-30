import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import { isSameGitRepository } from '../../../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginInstallLinkCatalog } from '../../../../../shared/plugins/catalog/plugin-install-link'
import { usePluginPreviewRequestStore } from '@/store/plugins/navigation/plugin-preview-request'

export type { PluginCatalogToAdd } from '@/store/plugins/navigation/plugin-preview-request'

function installLinkSources(
  catalog: PluginInstallLinkCatalog,
  sources: readonly PluginMarketplaceHostSourceState[]
): PluginMarketplaceHostSourceState[] {
  return sources.filter((source) =>
    catalog.kind === 'official'
      ? source.official
      : isSameGitRepository(source.source.url, catalog.source.url)
  )
}

/**
 * Serves an install link once the catalog has loaded: opens the plugin's page, or first asks
 * before adding a catalog the user doesn't have. A plugin the cached catalog doesn't list gets one
 * refresh of the link's catalog. Never installs.
 */
export function usePluginInstallLink({
  plugins,
  sources,
  listings,
  loading,
  loadMarketplaceData,
  open
}: {
  plugins: readonly { pluginKey: string }[]
  sources: readonly PluginMarketplaceHostSourceState[]
  listings: readonly PluginMarketplaceHostListing[]
  loading: boolean
  loadMarketplaceData: () => Promise<void>
  open?: (pluginKey: string) => void
}) {
  const link = usePluginPreviewRequestStore((state) => state.link)
  const catalogToAdd = usePluginPreviewRequestStore((state) => state.catalogToAdd)
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null)
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  })
  useEffect(() => {
    if (!link || loading) {
      return
    }
    const { pluginKey } = link
    const linkSources = installLinkSources(link.catalog, sources)
    if (link.catalog.kind === 'official' || linkSources.length > 0) {
      usePluginPreviewRequestStore.setState({ link: null, catalogToAdd: null })
      openRef.current?.(pluginKey)
      const found = [...plugins, ...listings].some((entry) => entry.pluginKey === pluginKey)
      if (!found && linkSources.length > 0) {
        const refreshLinkSources = async (): Promise<void> => {
          setRefreshingKey(pluginKey)
          await Promise.allSettled(
            linkSources.map(({ id }) => window.api.plugins.refreshMarketplaces({ sourceId: id }))
          )
          await loadMarketplaceData()
          setRefreshingKey((current) => (current === pluginKey ? null : current))
        }
        void refreshLinkSources()
      }
    } else {
      usePluginPreviewRequestStore.setState({
        link: null,
        catalogToAdd: { pluginKey, source: link.catalog.source }
      })
    }
  }, [link, loading, plugins, sources, listings, loadMarketplaceData])

  const confirmCatalog = async (): Promise<void> => {
    if (!catalogToAdd) {
      return
    }
    await window.api.plugins.addMarketplace(catalogToAdd.source)
    await loadMarketplaceData()
    usePluginPreviewRequestStore.setState({ catalogToAdd: null })
    openRef.current?.(catalogToAdd.pluginKey)
  }
  const cancelCatalog = (): void => usePluginPreviewRequestStore.setState({ catalogToAdd: null })
  return { refreshingKey, catalogToAdd, confirmCatalog, cancelCatalog }
}
