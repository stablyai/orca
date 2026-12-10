// How item mail tells a bot that Orca withdrew its `--while` question.
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import {
  botItemAskWithdrawnOf,
  botItemAskWithdrawnWords
} from '../../shared/bots/bot-item-ask-while'
import type { BotItemEventRecord } from './bot-items-schema'

/** The mail's next step after a withdrawal. */
export const BOT_ITEM_WITHDREW_NEXT =
  'What kept your question open has settled, so your owner no longer sees it. Close the item if nothing is left to do, or ask again if it still matters.'

export function isBotItemWithdrawal(event: BotItemEventRecord): boolean {
  return event.kind === 'status' && event.actor.kind === 'orca' && event.data.cause === 'withdrawn'
}

/** The change line for Orca's withdrawal; null for any other event. */
export function botItemWithdrawalWords(event: BotItemEventRecord): string | null {
  const withdrawn = isBotItemWithdrawal(event) ? botItemAskWithdrawnOf(event.data.withdrawn) : null
  return withdrawn
    ? `withdrew your open question because ${inlineUntrusted(botItemAskWithdrawnWords(withdrawn), 400)}, and moved it to In progress`
    : null
}
