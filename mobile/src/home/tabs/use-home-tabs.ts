import { useLocalSearchParams, useNavigation } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { isHomeTabId, type HomeTabId } from './home-tabs'
import type { UsageRefreshRequest } from './usage-widget-refresh-request'

/** Home's selected tab, picked by a tap or by a ?tab= link. */
export function useHomeTabs() {
  const [tab, setTab] = useState<HomeTabId>('feed')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['feed']))
  const selectTab = useCallback((next: HomeTabId) => {
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])

  // The usage widget opens ?tab=usage&host=<desktop it shows>; it can't fetch, so landing there
  // refreshes that desktop. Clearing the params lets the same tap work again. Clear them through the
  // Home screen's navigation: on a cold start the root navigator isn't ready for router.setParams yet.
  const link = useLocalSearchParams<{ tab?: string; host?: string }>()
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>()
  const [usageRefresh, setUsageRefresh] = useState<UsageRefreshRequest>({ id: 0, hostId: null })
  useEffect(() => {
    if (!isHomeTabId(link.tab)) {
      return
    }
    selectTab(link.tab)
    if (link.tab === 'usage') {
      const hostId = typeof link.host === 'string' ? link.host : null
      setUsageRefresh((request) => ({ id: request.id + 1, hostId }))
    }
    navigation.setParams({ tab: undefined, host: undefined })
  }, [link.tab, link.host, navigation, selectTab])

  return { tab, visitedTabs, selectTab, usageRefresh }
}
