import { pluginCatalogGitCopy } from '../presentation/plugin-catalog-git-copy'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { usePluginPreviewRequestStore } from '@/store/plugins/navigation/plugin-preview-request'
import { PluginPreviewCache } from './plugin-preview-cache'
import { requestPluginInstallCounts } from '@/store/plugins/installation/plugin-install-counts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getOrcaCloudTeamCapabilities,
  ORCA_CLOUD_TEAM_POLICY_FLAGS as flags
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'

/** A plugin page's manifest read; a failure means nothing is known, not "nothing needed". */
export type PluginPagePreview =
  | { ok: true; preview: PluginMarketplaceHostInstallPreview }
  | { ok: false }

function marketplaceError(cause: unknown, fallback: string): string {
  console.warn('[plugins] marketplace action failed:', cause)
  return fallback
}

/** Reads each listing's install preview once; a failed read is retried on the next ask. */
export function createPluginPagePreviewCache(): PluginPreviewCache {
  return new PluginPreviewCache((listing) =>
    window.api.plugins
      .previewMarketplacePlugin({
        marketplaceSourceId: listing.marketplaceSourceId,
        pluginKey: listing.pluginKey
      })
      .then((preview): PluginPagePreview => ({ ok: true, preview }))
      .catch((cause: unknown): PluginPagePreview => {
        console.warn('[plugins] plugin page preview failed:', cause)
        return { ok: false }
      })
  )
}

/**
 * The plugin catalog: its sources and listings, refresh, and the install/update preview a
 * listing opens. Requests a newer load superseded, or that finish after unmount, are dropped.
 */
export function usePluginCatalog({
  onRefreshInstalled,
  onOpenRequested
}: {
  onRefreshInstalled?: () => Promise<void>
  /** A plugin asked for from outside Settings (a file-type suggestion); opens its page. */
  onOpenRequested?: (pluginKey: string) => void
}) {
  const t = useTranslate()
  const [sources, setSources] = useState<PluginMarketplaceHostSourceState[]>([])
  const [listings, setListings] = useState<PluginMarketplaceHostListing[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshBusy, setRefreshBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(false)
  const requestRef = useRef(0)
  const [previewCache] = useState(createPluginPagePreviewCache)
  const teamCapabilities = useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    getOrcaCloudTeamCapabilities(orcaProfileAuthStatus)
  )
  const catalogPolicy = useMemo(() => {
    const policy = teamCapabilities?.teamPolicy
    return JSON.stringify([
      policy?.internalCatalogs,
      policy?.internalCatalogAttribution,
      policy?.requiredPluginRules,
      policy?.blockedPlugins,
      teamCapabilities?.flags[flags.plugins],
      teamCapabilities?.flags[flags.officialPlugins],
      teamCapabilities?.flags[flags.communityPlugins],
      teamCapabilities?.flags[flags.allowMemberSources]
    ])
  }, [teamCapabilities])

  const latestReadRef = useRef<Promise<PluginMarketplaceHostListing[] | null> | null>(null)
  // Why apart from latestReadRef: a settled latest read must not be joined while an older one runs.
  const pendingLatestReadRef = useRef<Promise<PluginMarketplaceHostListing[] | null> | null>(null)
  /**
   * Reads the catalog and resolves the listings it shows, or null when the read failed. A read
   * a newer one superseded resolves that one's result, since only the newer one reaches the page.
   */
  const readMarketplaceData = useCallback(
    (waitForRefresh: boolean): Promise<PluginMarketplaceHostListing[] | null> => {
      const requestId = ++requestRef.current
      requestPluginInstallCounts()
      const args = waitForRefresh ? { waitForRefresh: true as const } : {}
      const read = (async (): Promise<PluginMarketplaceHostListing[] | null> => {
        try {
          const [nextSources, nextListings] = await Promise.all([
            window.api.plugins.listMarketplaces(args),
            window.api.plugins.listMarketplacePlugins(args)
          ])
          if (mountedRef.current && requestId === requestRef.current) {
            setSources(nextSources)
            setListings(nextListings)
            previewCache.retainListed(nextListings)
            setError(null)
          }
          return nextListings
        } catch (cause) {
          if (mountedRef.current && requestId === requestRef.current) {
            setError(
              pluginCatalogGitCopy(cause, translate) ??
                marketplaceError(
                  cause,
                  translate(
                    'auto.components.settings.PluginMarketplaceBrowser.loadFailed',
                    'Could not load catalog plugins.'
                  )
                )
            )
          }
          return null
        } finally {
          if (mountedRef.current && requestId === requestRef.current) {
            setLoading(false)
          }
        }
      })()
      const settled: Promise<PluginMarketplaceHostListing[] | null> = read.then((result) => {
        if (pendingLatestReadRef.current === settled) {
          pendingLatestReadRef.current = null
        }
        return latestReadRef.current === settled || !latestReadRef.current
          ? result
          : latestReadRef.current
      })
      latestReadRef.current = settled
      pendingLatestReadRef.current = settled
      return settled
    },
    [previewCache]
  )
  const loadMarketplaceData = useCallback(async (): Promise<void> => {
    await readMarketplaceData(true)
  }, [readMarketplaceData])
  // Why not waitForRefresh: the preview read the cached catalog, so the cache already has the
  // newer release; waiting on a fetch could hold the click for seconds. Why join the latest read
  // while it runs: superseding it would drop the listings it may still be waiting to refresh.
  const rereadCachedCatalog = useCallback(
    () => pendingLatestReadRef.current ?? readMarketplaceData(false),
    [readMarketplaceData]
  )

  useEffect(() => {
    mountedRef.current = true
    void loadMarketplaceData()
    return () => {
      mountedRef.current = false
      requestRef.current += 1
    }
  }, [loadMarketplaceData, catalogPolicy])

  const refresh = async (): Promise<void> => {
    setRefreshBusy(true)
    setError(null)
    try {
      await Promise.all([window.api.plugins.refreshMarketplaces({}), onRefreshInstalled?.()])
      await loadMarketplaceData()
    } catch (cause) {
      if (mountedRef.current) {
        setError(
          pluginCatalogGitCopy(cause, t) ??
            marketplaceError(
              cause,
              t(
                'auto.components.settings.PluginMarketplaceBrowser.refreshFailed',
                "Couldn't refresh catalogs. Try again."
              )
            )
        )
      }
    } finally {
      if (mountedRef.current) {
        setRefreshBusy(false)
      }
    }
  }

  const previewRequest = usePluginPreviewRequestStore((state) => state.request)
  const openRequestedRef = useRef(onOpenRequested)
  useLayoutEffect(() => {
    openRequestedRef.current = onOpenRequested
  })
  // Why the page: a suggestion leads to the same one-action install as the catalog, not a dialog.
  useEffect(() => {
    if (!previewRequest || loading) {
      return
    }
    // Why clear even without a match: a request that can't be served must not pop open later.
    usePluginPreviewRequestStore.setState({ request: null })
    const listing = listings.find(
      (candidate) =>
        candidate.marketplaceSourceId === previewRequest.marketplaceSourceId &&
        candidate.pluginKey === previewRequest.pluginKey
    )
    if (listing) {
      openRequestedRef.current?.(listing.pluginKey)
    }
  }, [previewRequest, listings, loading])

  const fetchPreview = useCallback(
    (listing: PluginMarketplaceHostListing) => previewCache.fetch(listing),
    [previewCache]
  )

  return {
    fetchPreview,
    sources,
    listings,
    loading,
    refreshBusy,
    error,
    loadMarketplaceData,
    rereadCachedCatalog,
    refresh
  }
}
