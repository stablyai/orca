import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { answerSecondTabTap, type SecondTabTaps } from '../../components/nav-bar/second-tab-tap'
import { ListFoldContext } from '../../layout/list-fold'
import { useHomeTabRequest } from '../../navigation/home-tab-request'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { HOME_TABS, type HomeTabId } from './home-tabs'

// As long as Home takes to load anew; a page that restarts later must not go back to an old request.
const REQUEST_LIFE_MS = 5_000
let answeredAt: number | null = null

/** Home's tabs: Feed, or the tab the app was closed on. */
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

  // The app may go on naming a request long answered.
  const asked = useHomeTabRequest()
  const answered = useRef(false)
  useEffect(() => {
    const known = HOME_TABS.find((id) => id === asked?.tab)
    if (known && asked && asked.at !== answeredAt && Date.now() - asked.at < REQUEST_LIFE_MS) {
      answeredAt = asked.at
      answered.current = true
      showTab(known)
    }
  }, [asked, showTab])
  useEffect(() => {
    void takeLaunchHomeTab().then((restored) => {
      const known = HOME_TABS.find((id) => id === restored)
      if (known && !answered.current) {
        showTab(known)
      }
    })
  }, [showTab])
  useEffect(() => recordHomeTab(tab), [tab])

  return { tab, visitedTabs, selectTab, secondTaps }
}
