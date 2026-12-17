import { useState, type ReactNode } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { LazyBackgroundService } from '@/app-shell/LazyBackgroundService'
import {
  useRightSidebarActivityBot,
  useRightSidebarActivityItems,
  type RightSidebarActivityItems
} from './use-right-sidebar-activity-items'
import type { RightSidebarReportedBotBadges } from './right-sidebar-bot-badges'

// The bot reads load only once a bot's workspace is shown; until then its badges read 0.
const RightSidebarBotBadgeSource = lazyWithPreload(
  () =>
    import('./right-sidebar-bot-badges').then((module) => ({
      default: module.RightSidebarBotBadgeSource
    })),
  { reloadKey: 'right-sidebar-bot-badges', canRecover: () => false }
)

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
  const items = useRightSidebarActivityItems({ rightSidebarOpen, botBadges })
  const botBadgeSource = bot ? (
    <LazyBackgroundService boundaryId="right-sidebar.bot-badges">
      <RightSidebarBotBadgeSource bot={bot} onBadges={setReported} />
    </LazyBackgroundService>
  ) : null
  return { ...items, botBadgeSource }
}
