import { useCallback, useEffect, useState } from 'react'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { usePendingIncomingShare } from '../../share/incoming-share'
import { HOME_TABS, type HomeTabId } from './home-tabs'

/** Home's tabs: Feed, or the tab the app was closed on. */
export function useHomeTabs() {
  const [tab, setTab] = useState<HomeTabId>('feed')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['feed']))
  const selectTab = useCallback((next: HomeTabId) => {
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])

  useEffect(() => {
    void takeLaunchHomeTab().then((restored) => {
      const known = HOME_TABS.find((id) => id === restored)
      if (known) {
        selectTab(known)
      }
    })
  }, [selectTab])
  useEffect(() => recordHomeTab(tab), [tab])

  // Feed holds the share card, so a share that lands on another tab still says why Home opened.
  const sharePending = usePendingIncomingShare() !== null
  useEffect(() => {
    if (sharePending) {
      selectTab('feed')
    }
  }, [selectTab, sharePending])

  return { tab, visitedTabs, selectTab }
}
