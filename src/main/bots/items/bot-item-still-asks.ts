import { botItemQuestionLine, botItemQuestionShape } from '../../../shared/bots/items/bot-item-ask'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'

const QUOTE_LIMIT = 140

/** Tells a bot whose item stays in Needs you what still waits, and how to record an answer given elsewhere.
 *  The version goes only with the words it was read with, so a question asked since refuses the command.
 *  Null when nothing the bot wrote waits. */
export function botItemStillAsks(
  tables: Pick<BotItemsTables, 'events'>,
  item: BotItemRecord,
  waitingAsk: number | null,
  next: { answered: string; open: string }
): string | null {
  const events = [...new Set([waitingAsk, item.questionEvent])]
    .flatMap((id) => (id === null ? [] : tables.events(item.uid, id - 1, 1)))
    // The owner's own Needs you note asks them nothing.
    .filter(({ actor }) => actor.kind === 'bot')
    .map(({ data }) => botItemQuestionShape(data))
  const lines = events
    .map(({ body, decisions }) => botItemQuestionLine(decisions[0]?.question ?? body))
    .filter(Boolean)
  if (lines.length === 0) {
    return null
  }
  // Some of an ask's several questions may be answered already, so none is quoted.
  const partly = events.some(({ decisions }) => decisions.length > 1)
  const open = partly
    ? `has a question open for your owner; read it with \`orca bot item show ${item.number}\`.`
    : `asks your owner: ${lines.map((line) => `"${ellipsizeCodeUnits(line, QUOTE_LIMIT)}"`).join(', ')}.`
  const done =
    partly || lines.length > 1
      ? 'answered, dropped or handed over every open question'
      : 'answered that question, dropped it or handed it to someone else'
  return `Item ${item.number} still ${open} If your owner ${done}, run \`orca bot item set ${item.number} --expected-version ${item.version} --status in-progress --comment 'You said in chat: <their words>'\`${next.answered}. If not, ${next.open}.`
}
