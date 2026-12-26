import { botItemQuestionLine, botItemQuestionShape } from '../../../shared/bots/items/bot-item-ask'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'

/** Tells a bot whose item stays in Needs you what still waits, and how to record an answer given elsewhere.
 *  The version goes only with the words it was read with, so a question asked since refuses the command. */
export function botItemStillAsks(
  tables: Pick<BotItemsTables, 'events'>,
  item: BotItemRecord,
  waitingAsk: number | null,
  next = { answered: ' (`--status done` if nothing is left)', open: 'leave it' }
): string {
  const asked = [...new Set([waitingAsk, item.questionEvent])]
    .flatMap((id) => (id === null ? [] : tables.events(item.uid, id - 1, 1)))
    .map(({ data }) => botItemQuestionShape(data))
  // Some of several questions may be answered already, so none is quoted.
  const several = asked.some(({ decisions }) => decisions.length > 1)
  const quoted = asked
    .map(({ body, decisions }) => `"${botItemQuestionLine(decisions[0]?.question ?? body)}"`)
    .join(', ')
  const open = several
    ? `has a question open for your owner; read it with \`orca bot item show ${item.number}\`.`
    : `asks your owner: ${quoted || 'take a look.'}`
  return `Item ${item.number} still ${open} If your owner answered ${several ? 'every open question' : 'that question'}, dropped it or handed it to someone else, run \`orca bot item set ${item.number} --expected-version ${item.version} --status in-progress --comment 'You said in chat: <their words>'\`${next.answered}. If not, ${next.open}.`
}
