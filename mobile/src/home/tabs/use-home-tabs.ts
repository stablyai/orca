import { useCallback, useEffect, useRef, useState } from 'react'
import { answerSecondTabTap, type SecondTabTaps } from '../../components/nav-bar/second-tab-tap'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { noteHomeTouched } from '../../whats-new/use-launch-announcement'
import type { OpenHomeLink } from './home-link'
import { HOME_TABS, type HomeTabId } from './home-tabs'
import type { UsageRefreshRequest } from './usage-widget-refresh-request'
import { useHomeLink } from './use-home-link'

/** Home's tabs: Feed, the tab the app was closed on, or the one a ?tab= link names. */
export function useHomeTabs() {
  const [tab, setTab] = useState<HomeTabId>('feed')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['feed']))
  const [secondTaps] = useState(
    () => new Map<HomeTabId, SecondTabTaps>(HOME_TABS.map((id) => [id, new Set()]))
  )
  const open = useRef<HomeTabId>('feed')
  const showTab = useCallback((next: HomeTabId) => {
    open.current = next
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])
  const selectTab = useCallback(
    (next: HomeTabId) =>
      next === open.current ? answerSecondTabTap(secondTaps.get(next)) : showTab(next),
    [secondTaps, showTab]
  )

  // A launch by a ?tab= link restores nothing, so this never replaces the link's tab.
  useEffect(() => {
    void takeLaunchHomeTab().then((restored) => {
      const known = HOME_TABS.find((id) => id === restored)
      if (known) {
        showTab(known)
      }
    })
  }, [showTab])
  useEffect(() => recordHomeTab(tab), [tab])

  // The usage widget opens ?tab=usage&host=<desktop it shows>; it can't fetch, so landing there
  // refreshes that desktop.
  const [usageRefresh, setUsageRefresh] = useState<UsageRefreshRequest>({ id: 0, hostId: null })
  useHomeLink(
    useCallback<OpenHomeLink>(
      (linked, hostId) => {
        // An announcement would cover the tab the link asked for.
        noteHomeTouched()
        showTab(linked)
        if (linked === 'usage') {
          setUsageRefresh((request) => ({ id: request.id + 1, hostId }))
        }
      },
      [showTab]
    )
  )

  return { tab, visitedTabs, selectTab, secondTaps, usageRefresh }
}
