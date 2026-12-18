import { useLayoutEffect, useMemo } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotNeedsYouCount, useBotNow } from '../../bots/use-bot-now'
import type { RightSidebarBotBadges } from './use-right-sidebar-activity-items'

export type RightSidebarReportedBotBadges = { bot: Bot; badges: RightSidebarBotBadges }

/** The shown bot's Needs you count and connectors to finish, for the sidebar's tab badges. */
export function useRightSidebarBotBadges(bot: Bot | null): RightSidebarBotBadges {
  const now = useBotNow(bot)
  // Publishes the count for the sidebar row and Cmd+J while mounted.
  const needsYou = useBotNeedsYouCount(bot, now)
  // The same read as Activity's count, so connector reads aren't repeated for the tab.
  const connectorsNeedingOwner = now.needs.filter((need) => need.kind === 'connector').length
  return useMemo(() => ({ needsYou, connectorsNeedingOwner }), [needsYou, connectorsNeedingOwner])
}

/** Headless: reports badges before paint, so a loaded sidebar never shows another bot's counts. */
export function RightSidebarBotBadgeSource({
  bot,
  onBadges
}: {
  bot: Bot
  onBadges: (reported: RightSidebarReportedBotBadges) => void
}): null {
  const badges = useRightSidebarBotBadges(bot)
  useLayoutEffect(() => onBadges({ bot, badges }), [bot, badges, onBadges])
  return null
}
