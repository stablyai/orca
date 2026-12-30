import { useCallback, useEffect, useState } from 'react'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import type { OpenHomeLink } from './home-link'
import { HOME_TABS, type HomeTabId } from './home-tabs'
import type { UsageRefreshRequest } from './usage-widget-refresh-request'
import { useHomeLink } from './use-home-link'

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
  // refreshes that desktop.
  const [usageRefresh, setUsageRefresh] = useState<UsageRefreshRequest>({ id: 0, hostId: null })
  useHomeLink(
    useCallback<OpenHomeLink>(
      (linked, hostId) => {
        selectTab(linked)
        if (linked === 'usage') {
          setUsageRefresh((request) => ({ id: request.id + 1, hostId }))
        }
      },
      [selectTab]
    )
  )

  return { tab, visitedTabs, selectTab, usageRefresh }
}
