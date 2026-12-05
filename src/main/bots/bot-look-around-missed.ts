// When a slot that went by unrun earns a receipt: the owner's "didn't run" notes count only what the
// runner saw miss.
import type { Bot } from '../../shared/bot-types'
import { botLookAround } from '../../shared/bots/bot-look-around'
import type { BotLookState } from './bot-look-around-state'

/** A receipt only for a bot unchanged since the slot, seen by an awake host: one paused, turned off
 *  or edited since may simply not have been due then. `bots` is the roster as it stands now. */
export function missedLookIsNews(
  bots: readonly Bot[],
  bot: Bot,
  state: BotLookState,
  missedAt: number,
  settled: boolean
): boolean {
  return (
    settled &&
    bot.updatedAt <= missedAt &&
    !state.missedSlots?.includes(missedAt) &&
    bots.some(
      (current) =>
        current.id === bot.id &&
        !current.paused &&
        botLookAround(current).on &&
        current.updatedAt === bot.updatedAt
    )
  )
}
