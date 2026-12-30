import { useCallback, useEffect, useState } from 'react'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { useHomeTabOrder } from './home-tab-order'
import { firstHomeTab, HOME_TABS, type HomeTabId } from './home-tabs'

/** Home's tabs: the first in the bar, or the tab the app was closed on. */
export function useHomeTabs() {
  const first = firstHomeTab(useHomeTabOrder().order)
  const [restored, setRestored] = useState(false)
  // Null until one is picked or reopened, so Home follows the bar's first tab as it settles.
  const [picked, setPicked] = useState<HomeTabId | null>(null)
  const tab = picked ?? first
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visited, setVisited] = useState<ReadonlySet<HomeTabId>>(() => new Set([tab]))
  const visitedTabs = visited.has(tab) ? visited : new Set([...visited, tab])
  if (visitedTabs !== visited) {
    setVisited(visitedTabs)
  }
  const selectTab = useCallback((next: HomeTabId) => setPicked(next), [])

  useEffect(() => {
    void takeLaunchHomeTab().then((savedTab) => {
      const known = HOME_TABS.find((id) => id === savedTab)
      if (known) {
        // One tapped while the last place was still loading stays.
        setPicked((now) => now ?? known)
      }
      setRestored(true)
    })
  }, [])
  useEffect(() => {
    if (restored) {
      recordHomeTab(tab)
    }
  }, [restored, tab])

  return { tab, first, visitedTabs, selectTab }
}
