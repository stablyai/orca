import type { AppStateView } from '@/store/retained-views/app-state-view'
import { readBotItemsNeedingOwner } from '@/lib/bot-catalog-snapshot'
import { botNeedsYouCount } from '../../../../../shared/bots/needs-you/bot-now'
import { useLayoutEffect, useMemo } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotNeedsYouCount, useBotNow, readBotNow } from '../../bots/needs-you/use-bot-now'
import type { RightSidebarBotBadges } from './use-right-sidebar-activity-items'

const connectorCount = (now: ReturnType<typeof readBotNow>) =>
  now.needs.filter((need) => need.kind === 'connector').length

/** The shown bot's Needs you count and connectors to finish, for the sidebar's tab badges. */
function useRightSidebarBotBadges(bot: Bot): RightSidebarBotBadges {
  const now = useBotNow(bot)
  // Publishes the count for the sidebar row and Cmd+J while mounted.
  const needsYou = useBotNeedsYouCount(bot, now)
  // The same read as Activity's count, so connector reads aren't repeated for the tab.
  const connectorsNeedingOwner = connectorCount(now)
  return useMemo(() => ({ needsYou, connectorsNeedingOwner }), [needsYou, connectorsNeedingOwner])
}

/** Headless: reports badges before paint, so a loaded sidebar never shows another bot's counts. */
export function RightSidebarBotBadgeSource({
  bot,
  displayed,
  onBadges
}: {
  bot: Bot
  displayed: RightSidebarBotBadges | undefined
  onBadges: (badges: RightSidebarBotBadges) => void
}): null {
  const badges = useRightSidebarBotBadges(bot)
  useLayoutEffect(() => {
    if (
      badges.needsYou !== (displayed?.needsYou ?? 0) ||
      badges.connectorsNeedingOwner !== (displayed?.connectorsNeedingOwner ?? 0)
    ) {
      onBadges(badges)
    }
  }, [badges, displayed, onBadges])
  return null
}

export function readInitialBadges(bot: Bot, view: AppStateView) {
  const now = readBotNow(bot, view)
  return {
    needsYou: botNeedsYouCount(now.needsYou, readBotItemsNeedingOwner(bot) ?? 0),
    connectorsNeedingOwner: connectorCount(now)
  }
}
