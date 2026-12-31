import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { answerSecondTabTap, type SecondTabTaps } from '../../components/nav-bar/second-tab-tap'
import { recordHomeTab, takeLaunchHomeTab } from '../../navigation/restore/launch-place-session'
import { selectUpdatesBucket } from '../bots/home-bot-buckets'
import type { HomeBotRow } from '../bots/home-bot-rows'
import {
  firstVisibleInlineTab,
  HOME_TABS,
  isHomeBarItemId,
  isHomeTabConfigHydrated,
  isInlineHomeTab,
  readHomeTabConfig,
  resolveHomeTabBadges,
  useHomeTabConfig,
  whenHomeTabConfigHydrated,
  type HomeTabConfig
} from './home-tab-order'
import type { HomeBarItemId, HomeTabId } from './home-tabs'
import type { HomeTabBadges } from './MobileHomeTabBar'

/**
 * Home's tabs: waits for persisted tab config hydration and one-shot `takeLaunchHomeTab()`
 * before committing the initial landing tab so hidden tabs stay unmounted.
 */
export function useHomeTabs() {
  const config = useHomeTabConfig()
  const fallbackTab = useMemo(() => firstVisibleInlineTab(config), [config])
  const [tab, setTab] = useState<HomeTabId>(() => fallbackTab)
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(
    () => new Set([fallbackTab])
  )
  const [secondTaps] = useState(
    () => new Map<HomeTabId, SecondTabTaps>(HOME_TABS.map((id) => [id, new Set()]))
  )
  const open = useRef<HomeTabId>(fallbackTab)
  const userSelectedRef = useRef(false)
  const bootResolvedRef = useRef(false)
  const prevHiddenRef = useRef<ReadonlySet<HomeBarItemId>>(new Set(config.hidden))

  const showTab = useCallback((next: HomeTabId) => {
    open.current = next
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])

  const selectTab = useCallback(
    (next: HomeTabId) => {
      userSelectedRef.current = true
      if (next === open.current) {
        answerSecondTabTap(secondTaps.get(next))
      } else {
        showTab(next)
      }
    },
    [secondTaps, showTab]
  )

  useEffect(() => {
    let active = true
    void Promise.all([whenHomeTabConfigHydrated(), takeLaunchHomeTab()]).then(([, restored]) => {
      if (!active) {
        return
      }
      bootResolvedRef.current = true
      const latestConfig = readHomeTabConfig()
      const hydratedFallback = firstVisibleInlineTab(latestConfig)
      const hidden = new Set(latestConfig.hidden)
      const validRestored =
        restored && isHomeBarItemId(restored) && isInlineHomeTab(restored) && !hidden.has(restored)
          ? restored
          : null
      const resolved = validRestored ?? hydratedFallback

      if (!userSelectedRef.current) {
        open.current = resolved
        setTab(resolved)
        setVisitedTabs(new Set([resolved]))
        recordHomeTab(resolved)
      }
    })
    return () => {
      active = false
    }
  }, [])

  // Only fall back when a visibility change newly hides the active tab; explicit in-app
  // navigation to an already-hidden tab (e.g. "See all agents") stays open.
  useEffect(() => {
    if (!bootResolvedRef.current && !isHomeTabConfigHydrated()) {
      return
    }
    const prevHidden = prevHiddenRef.current
    const nextHidden = new Set<HomeBarItemId>(config.hidden)
    prevHiddenRef.current = nextHidden
    if (nextHidden.has(tab) && !prevHidden.has(tab)) {
      open.current = fallbackTab
      setTab(fallbackTab)
      setVisitedTabs((visited) =>
        visited.has(fallbackTab) ? visited : new Set([...visited, fallbackTab])
      )
      recordHomeTab(fallbackTab)
    }
  }, [config.hidden, fallbackTab, tab])

  useEffect(() => {
    open.current = tab
    recordHomeTab(tab)
  }, [tab])

  return { tab, fallbackTab, visitedTabs, selectTab, secondTaps, tabConfig: config }
}

export function useHomeTabBadges(
  config: HomeTabConfig,
  data: {
    bots: { rows: readonly HomeBotRow[] }
    needsYou: { asks: readonly unknown[]; unfetchedAsks: number; askingBotIds: ReadonlySet<string> }
    agentList: { now: number }
    botAsks: number
    agentsNeedingYou: readonly unknown[]
    activityNeedsYou: number
  }
): HomeTabBadges {
  const feedUnreadOnly = useMemo(
    () =>
      selectUpdatesBucket(data.bots.rows, data.needsYou.askingBotIds, data.agentList.now)
        .unreadOnlyCount,
    [data.bots.rows, data.needsYou.askingBotIds, data.agentList.now]
  )
  return useMemo(
    () =>
      resolveHomeTabBadges({
        config,
        feedBadge: data.needsYou.asks.length + data.needsYou.unfetchedAsks + feedUnreadOnly,
        botsBadge: data.botAsks,
        agentsBadge: data.agentsNeedingYou.length,
        activityBadge: data.activityNeedsYou
      }),
    [
      config,
      data.needsYou.asks.length,
      data.needsYou.unfetchedAsks,
      feedUnreadOnly,
      data.botAsks,
      data.agentsNeedingYou.length,
      data.activityNeedsYou
    ]
  )
}
