import { botItemQuestionLine, botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'

const QUOTE_LIMIT = 140

/** What keeps an item in Needs you, as one fact for its bot. */
export function botItemStillAsks(
  tables: Pick<BotItemsTables, 'events'>,
  item: BotItemRecord,
  waitingAsk: number | null
): string {
  const asked = [...new Set([waitingAsk, item.questionEvent])]
    .flatMap((id) => (id === null ? [] : tables.events(item.uid, id - 1, 1)))
    // The owner's own Needs you note asks them nothing.
    .filter(({ actor }) => actor.kind === 'bot')
    .flatMap(({ data }) => {
      const { body, decisions } = botItemQuestionShape(data)
      return decisions.length > 0 ? decisions.map(({ question }) => question) : [body]
    })
  const quotes = asked
    .map((words) => botItemQuestionLine(words))
    .filter(Boolean)
    .map((line) => `"${ellipsizeCodeUnits(line, QUOTE_LIMIT)}"`)
  return `Item ${item.number} waits on your owner${quotes.length > 0 ? `: ${quotes.join(', ')}` : ''}. It leaves Needs you when none of it is left for them to decide (--status in-progress --comment).`
}
