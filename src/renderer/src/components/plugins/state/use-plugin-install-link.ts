import { useEffect, useLayoutEffect, useRef } from 'react'
import type { PluginMarketplaceHostSourceState } from '../../../../../preload/api/plugins/plugin-host-api'
import {
  isSameGitRepository,
  OFFICIAL_MARKETPLACE_GIT_SOURCE,
  type PluginMarketplaceGitSource
} from '../../../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginInstallLinkCatalog } from '../../../../../shared/plugins/catalog/plugin-install-link'
import { usePluginPreviewRequestStore } from '@/store/plugins/navigation/plugin-preview-request'

export type { PluginCatalogToAdd } from '@/store/plugins/navigation/plugin-preview-request'

/** The source an install link names. The official catalog is not fetched until the user adds it. */
export function installLinkCatalogSource(
  catalog: PluginInstallLinkCatalog
): PluginMarketplaceGitSource {
  return catalog.kind === 'official' ? OFFICIAL_MARKETPLACE_GIT_SOURCE : catalog.source
}

/** Whether the link's catalog is one the user already has. */
export function isKnownInstallLinkCatalog(
  catalog: PluginInstallLinkCatalog,
  sources: readonly PluginMarketplaceHostSourceState[]
): boolean {
  const source = installLinkCatalogSource(catalog)
  return sources.some((known) => isSameGitRepository(known.source.url, source.url))
}

/**
 * Serves an install link once the catalog has loaded: opens the plugin's page, or first asks
 * before adding a catalog the user doesn't have. Never installs.
 */
export function usePluginInstallLink({
  sources,
  loading,
  loadMarketplaceData,
  open
}: {
  sources: readonly PluginMarketplaceHostSourceState[]
  loading: boolean
  loadMarketplaceData: () => Promise<void>
  open?: (pluginKey: string) => void
}) {
  const link = usePluginPreviewRequestStore((state) => state.link)
  const catalogToAdd = usePluginPreviewRequestStore((state) => state.catalogToAdd)
  const openRef = useRef(open)
  useLayoutEffect(() => {
    openRef.current = open
  })
  useEffect(() => {
    if (!link || loading) {
      return
    }
    if (isKnownInstallLinkCatalog(link.catalog, sources)) {
      usePluginPreviewRequestStore.setState({ link: null, catalogToAdd: null })
      openRef.current?.(link.pluginKey)
    } else {
      usePluginPreviewRequestStore.setState({
        link: null,
        catalogToAdd: {
          pluginKey: link.pluginKey,
          source: installLinkCatalogSource(link.catalog)
        }
      })
    }
  }, [link, loading, sources])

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
  return { catalogToAdd, confirmCatalog, cancelCatalog }
}
