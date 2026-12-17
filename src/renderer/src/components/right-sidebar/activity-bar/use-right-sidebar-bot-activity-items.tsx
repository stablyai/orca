import { useState, type ReactNode } from 'react'
import { LazyBackgroundService } from '@/app-shell/LazyBackgroundService'
import { botRefKey } from '@/lib/bot-hosts'
import {
  useRightSidebarActivityBot,
  useRightSidebarActivityItems,
  type RightSidebarActivityItems
} from './use-right-sidebar-activity-items'
import type { RightSidebarReportedBotBadges } from './right-sidebar-bot-badges'
import { RightSidebarBotBadgeSource } from './right-sidebar-bot-badge-source-lazy'

/** The loaded sidebar's tabs, badged with the shown bot's Needs you and connectors to finish.
 *  Render `botBadgeSource` once inside the sidebar so the counts follow the shown bot. */
export function useRightSidebarBotActivityItems({
  rightSidebarOpen
}: {
  rightSidebarOpen: boolean
}): RightSidebarActivityItems & { botBadgeSource: ReactNode } {
  const bot = useRightSidebarActivityBot(rightSidebarOpen)
  const [reported, setReported] = useState<RightSidebarReportedBotBadges | null>(null)
  const botBadges = bot && reported?.bot === bot ? reported.badges : undefined
  const items = useRightSidebarActivityItems({ rightSidebarOpen, bot, botBadges })
  // A failed load retries on the next shown bot instead of leaving the badges at 0 for the session.
  const botBadgeSource = bot ? (
    <LazyBackgroundService boundaryId="right-sidebar.bot-badges" resetKey={botRefKey(bot)}>
      <RightSidebarBotBadgeSource.WithFallback
        recoveryEnabled={false}
        fallback={null}
        bot={bot}
        onBadges={setReported}
      />
    </LazyBackgroundService>
  ) : null
  return { ...items, botBadgeSource }
}
