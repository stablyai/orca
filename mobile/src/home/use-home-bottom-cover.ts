import { useState } from 'react'
import { ACTIVITY_UNREAD_TOGGLE_HEIGHT } from '../activity/MobileActivityUnreadToggle'
import { spacing } from '../theme/mobile-theme'
import type { HomeTabId } from './tabs/home-tabs'
import { homeTabBarHeight } from './tabs/MobileHomeTabBar'

// Floating button height (56), gap above the tab bar, hitSlop (6), and breathing room for trailing controls.
const FAB_CLEARANCE = 56 + spacing.lg + 6 + spacing.md

/** What Home's floating bars cover at the bottom, and the room each tab's list leaves for them. */
export function useHomeBottomCover(args: {
  tab: HomeTabId
  feedSearches: boolean
  automationsHasFab: boolean
  bottomInset: number
}) {
  const { tab, feedSearches, automationsHasFab, bottomInset } = args
  const [tabBar, setTabBar] = useState(() => homeTabBarHeight(bottomInset))
  const [feedBar, setFeedBar] = useState(0)
  const [agentsBar, setAgentsBar] = useState(0)
  const [workspacesBar, setWorkspacesBar] = useState(0)
  const [botsBar, setBotsBar] = useState(0)
  // A search bar's height already counts the tab bar it stands on.
  const bars: Partial<Record<HomeTabId, number>> = {
    feed: feedSearches ? feedBar : 0,
    agents: agentsBar,
    workspaces: workspacesBar,
    bots: botsBar,
    activity: tabBar + ACTIVITY_UNREAD_TOGGLE_HEIGHT + spacing.lg,
    automations: automationsHasFab ? tabBar + FAB_CLEARANCE : 0
  }
  const belowLists = tabBar + spacing.xl
  const ownBar = bars[tab] ?? 0
  return {
    /** The open tab's own bar or button, 0 without one. */
    ownBar,
    tabBar,
    setTabBar,
    feedBar,
    setFeedBar,
    setAgentsBar,
    setWorkspacesBar,
    setBotsBar,
    covered: Math.max(tabBar, ownBar),
    belowLists,
    belowAutomations: belowLists + (automationsHasFab ? FAB_CLEARANCE : 0)
  }
}
