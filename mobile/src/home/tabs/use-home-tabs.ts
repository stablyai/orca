import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { answerSecondTabTap, type SecondTabTaps } from '../../components/nav-bar/second-tab-tap'
import { ListFoldContext } from '../../layout/list-fold'
import { endHomeTabRequest, useHomeTabRequest } from '../../navigation/home-tab-request'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { HOME_TABS, type HomeTabId } from './home-tabs'

/** Home's tabs: Feed, or the tab the app was closed on. */
export function useHomeTabs(searchOnOpen = false) {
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
  const fold = useContext(ListFoldContext)
  const selectTab = useCallback(
    (next: HomeTabId) => {
      const again = next === open.current
      if (fold && (again || fold.folded)) {
        fold.toggle()
      } else if (again) {
        answerSecondTabTap(secondTaps.get(next))
      }
      if (!again) {
        showTab(next)
      }
    },
    [fold, secondTaps, showTab]
  )

  const asked = useHomeTabRequest()
  const answered = useRef(false)
  useEffect(() => {
    const known = HOME_TABS.find((id) => id === asked?.tab)
    if (asked) {
      endHomeTabRequest(asked.at)
    }
    if (known) {
      answered.current = true
      showTab(known)
    }
  }, [asked, showTab])
  useEffect(() => {
    if (searchOnOpen) {
      return
    }
    void takeLaunchHomeTab().then((restored) => {
      const known = HOME_TABS.find((id) => id === restored)
      if (known && !answered.current) {
        showTab(known)
      }
    })
  }, [showTab, searchOnOpen])
  useEffect(() => {
    if (!searchOnOpen) {
      recordHomeTab(tab)
    }
  }, [tab, searchOnOpen])

  return { tab, visitedTabs, selectTab, secondTaps }
}
