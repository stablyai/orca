import { useCallback, useEffect, useState } from 'react'
import { usePendingIncomingShare } from '../../share/incoming-share'
import type { HomeTabId } from './home-tabs'

export function useHomeTabs() {
  const [tab, setTab] = useState<HomeTabId>('feed')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['feed']))

  const selectTab = useCallback((next: HomeTabId) => {
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])

  // Feed holds the share card, so a share that lands on another tab still says why Home opened.
  const sharePending = usePendingIncomingShare() !== null
  useEffect(() => {
    if (sharePending) {
      selectTab('feed')
    }
  }, [selectTab, sharePending])

  return { tab, visitedTabs, selectTab }
}
