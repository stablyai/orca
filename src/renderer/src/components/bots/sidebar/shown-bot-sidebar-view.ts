import {
  withSleepingBotsRevealed,
  type BotSidebarView
} from '#shared/bots/sidebar/bot-sidebar-view'
import type { AppState } from '@/store/types'

export const SHOWN_BOT_VIEW_FIELDS = ['botSidebarView', 'sleepingBotsRevealed'] as const

/** The Bots view to draw: the saved options, minus the sleeping filters while the shortcut reveals them. */
export function selectShownBotSidebarView(
  state: Pick<AppState, (typeof SHOWN_BOT_VIEW_FIELDS)[number]>
): BotSidebarView {
  return state.sleepingBotsRevealed
    ? withSleepingBotsRevealed(state.botSidebarView)
    : state.botSidebarView
}
