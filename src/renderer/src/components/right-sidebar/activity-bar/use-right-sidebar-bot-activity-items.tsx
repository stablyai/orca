import { useAppStateView } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { LazyBackgroundService } from '@/app-shell/LazyBackgroundService'
import { botRefKey } from '@/lib/bot-hosts'
import {
  useRightSidebarActivityBot,
  useRightSidebarActivityItems,
  type RightSidebarBotBadges,
  type RightSidebarActivityItems
} from './use-right-sidebar-activity-items'
import { initialBadges, RightSidebarBotBadgeSource } from './right-sidebar-bot-badge-source-lazy'
import { useRightSidebarProjectBotContext } from './use-right-sidebar-project-bot'

/** The loaded sidebar's tabs, badged with the shown bot's Needs you and connectors to finish.
 *  Render `botBadgeSource` once inside the sidebar so the counts follow the shown bot. */
export function useRightSidebarBotActivityItems({
  rightSidebarOpen
}: {
  rightSidebarOpen: boolean
}): RightSidebarActivityItems & { botBadgeSource: ReactNode } {
  const bot = useRightSidebarActivityBot(rightSidebarOpen)
  const projectBotContext = useRightSidebarProjectBotContext(rightSidebarOpen)
  const badgeBot = bot ?? projectBotContext?.bot ?? null
  const view = useAppStateView()
  // Seed a visit once. The mounted source owns all live changes.
  const visit = useMemo(
    () => ({ bot: badgeBot, initial: badgeBot ? initialBadges(badgeBot, view) : undefined }),
    [badgeBot, view]
  )
  const [reported, setReported] = useState<{ visit: typeof visit; badges: RightSidebarBotBadges }>()
  const onBadges = useCallback(
    (badges: RightSidebarBotBadges) => setReported({ visit, badges }),
    [visit]
  )
  const botBadges = reported?.visit === visit ? reported.badges : visit.initial
  const items = useRightSidebarActivityItems({
    rightSidebarOpen,
    bot,
    botBadges,
    projectBotContext
  })
  // A failed load retries on the next shown bot instead of leaving the badges at 0 for the session.
  const botBadgeSource = badgeBot ? (
    <LazyBackgroundService boundaryId="right-sidebar.bot-badges" resetKey={botRefKey(badgeBot)}>
      <RightSidebarBotBadgeSource.WithFallback
        recoveryEnabled={false}
        fallback={null}
        bot={badgeBot}
        displayed={botBadges}
        onBadges={onBadges}
      />
    </LazyBackgroundService>
  ) : null
  return { ...items, botBadgeSource }
}
