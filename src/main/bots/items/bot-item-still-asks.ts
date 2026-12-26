import type SyncDatabase from '../../sqlite/sync-database'
import { botItemQuestionLine, botItemQuestionShape } from '../../../shared/bots/items/bot-item-ask'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'

/** Tells a bot whose item stays in Needs you what still waits, and how to record an answer given elsewhere.
 *  The version goes only with the words it was read with, so a question asked since refuses the command. */
export function botItemStillAsks(
  db: SyncDatabase,
  item: BotItemRecord,
  waitingAsk: number | null,
  next: { answered: string; open: string }
): string {
  const asked = db
    .prepare('SELECT * FROM item_events WHERE id IN (?, ?) ORDER BY id')
    .all(waitingAsk, item.questionEvent)
    .flatMap((row) => {
      const { body, decisions } = botItemQuestionShape(eventRecordOf(row).data)
      return decisions.length > 0 ? decisions.map(({ question }) => question) : [body]
    })
  const quoted = asked.map((words) => `"${botItemQuestionLine(words)}"`).join(', ')
  return `Item ${item.number} still asks your owner: ${quoted || 'take a look.'} If your owner answered that question, dropped it or handed it to someone else, run \`orca bot item set ${item.number} --expected-version ${item.version} --status in-progress --comment 'You said in chat: <their words>'\`${next.answered}. If not, ${next.open}.`
}
