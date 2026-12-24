import { useLocalSearchParams, useNavigation } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { HOME_TABS, isHomeTabId, type HomeTabId } from './home-tabs'
import type { UsageRefreshRequest } from './usage-widget-refresh-request'

/** Home's tabs: Feed, the tab the app was closed on, or the one a ?tab= link names. */
export function useHomeTabs() {
  const [tab, setTab] = useState<HomeTabId>('feed')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['feed']))
  const selectTab = useCallback((next: HomeTabId) => {
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])

  // A launch by a ?tab= link restores nothing, so this never replaces the link's tab.
  useEffect(() => {
    void takeLaunchHomeTab().then((restored) => {
      const known = HOME_TABS.find((id) => id === restored)
      if (known) {
        selectTab(known)
      }
    })
  }, [selectTab])
  useEffect(() => recordHomeTab(tab), [tab])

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
