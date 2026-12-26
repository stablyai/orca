import { botItemQuestionLine, botItemQuestionShape } from '../../../shared/bots/items/bot-item-ask'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'

/** Tells a bot whose item stays in Needs you what still waits, and how to record an answer given elsewhere.
 *  The version goes only with the words it was read with, so a question asked since refuses the command. */
export function botItemStillAsks(
  tables: Pick<BotItemsTables, 'events'>,
  item: BotItemRecord,
  openQuestions: readonly string[],
  next = { answered: ' (`--status done` if nothing is left)', open: 'leave it' }
): string {
  const id = item.questionEvent
  const plain = (id === null ? [] : tables.events(item.uid, id - 1, 1))
    .map(({ data }) => botItemQuestionShape(data))
    .flatMap(({ body, decisions }) => (decisions.length > 0 ? [] : [body]))
  const asked = [...openQuestions, ...plain]
  const quoted = asked.map((words) => `"${botItemQuestionLine(words)}"`).join(', ')
  return `Item ${item.number} still asks your owner: ${quoted || 'take a look.'} If your owner answered ${asked.length > 1 ? 'all of that' : 'that question'}, dropped it or handed it to someone else, run \`orca bot item set ${item.number} --expected-version ${item.version} --status in-progress --comment 'You said in chat: <their words>'\`${next.answered}. If not, ${next.open}.`
}
