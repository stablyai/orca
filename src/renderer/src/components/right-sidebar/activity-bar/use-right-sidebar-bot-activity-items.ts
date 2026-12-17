import { useMemo } from 'react'
import { useBotNeedsYouCount, useBotNow } from '../../bots/use-bot-now'
import {
  useRightSidebarActivityBot,
  useRightSidebarActivityItems,
  type RightSidebarActivityItems
} from './use-right-sidebar-activity-items'

/** The loaded sidebar's tabs, badged with the shown bot's Needs you and connectors to finish. */
export function useRightSidebarBotActivityItems({
  rightSidebarOpen
}: {
  rightSidebarOpen: boolean
}): RightSidebarActivityItems {
  const bot = useRightSidebarActivityBot(rightSidebarOpen)
  const now = useBotNow(bot)
  // Publishes the count for the sidebar row and Cmd+J while mounted.
  const needsYou = useBotNeedsYouCount(bot, now)
  // The same read as Activity's count, so connector reads aren't repeated for the tab.
  const connectorsNeedingOwner = now.needs.filter((need) => need.kind === 'connector').length
  const botBadges = useMemo(
    () => ({ needsYou, connectorsNeedingOwner }),
    [needsYou, connectorsNeedingOwner]
  )
  return useRightSidebarActivityItems({ rightSidebarOpen, botBadges })
}
