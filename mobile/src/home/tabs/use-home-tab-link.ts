import { useLocalSearchParams, useNavigation } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import type { MobileHomeData } from '../use-mobile-home-data'
import { isHomeTabId, type HomeTabId } from './home-tabs'
import type { UsageRefreshRequest } from './usage-widget-refresh-request'

/** What the Usage tab needs to serve a usage widget tap. */
export type HomeTabLinkUsage = {
  refreshRequest: UsageRefreshRequest
  pairedHostIds: readonly string[] | null
}

// The usage widget opens ?tab=usage&host=<desktop it shows>; it can't fetch, so landing there
// refreshes that desktop. Clearing the params lets the same tap work again. Clear them through the
// Home screen's navigation: on a cold start the root navigator isn't ready for router.setParams yet.
export function useHomeTabLink(
  data: Pick<MobileHomeData, 'hostCatalogRead' | 'sortedHostCatalog'>,
  selectTab: (tab: HomeTabId) => void
): HomeTabLinkUsage {
  const link = useLocalSearchParams<{ tab?: string; host?: string }>()
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>()
  const { hostCatalogRead, sortedHostCatalog } = data
  // Until a catalog read succeeds, an empty list doesn't prove the widget's desktop was unpaired.
  const pairedHostIds = useMemo(
    () => (hostCatalogRead ? sortedHostCatalog.map((entry) => entry.id) : null),
    [hostCatalogRead, sortedHostCatalog]
  )
  const [refreshRequest, setRefreshRequest] = useState<UsageRefreshRequest>({
    id: 0,
    hostId: null
  })
  useEffect(() => {
    if (!isHomeTabId(link.tab)) {
      return
    }
    selectTab(link.tab)
    if (link.tab === 'usage') {
      const hostId = typeof link.host === 'string' ? link.host : null
      setRefreshRequest((request) => ({ id: request.id + 1, hostId }))
    }
    navigation.setParams({ tab: undefined, host: undefined })
  }, [link.tab, link.host, navigation, selectTab])
  return { refreshRequest, pairedHostIds }
}
