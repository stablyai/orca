// The withdrawal an owner's late reply would miss: Orca withdrew the question it names.
import {
  botItemAskWithdrawnOf,
  botItemAskWithdrawnWords,
  type BotItemAskWithdrawn
} from '../../shared/bots/bot-item-ask-while'
import type SyncDatabase from '../sqlite/sync-database'
import { BotItemError } from './bot-item-error'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'

/** Why Orca withdrew the question a late reply names, when it did. */
export function botItemWithdrawalAfter(
  db: SyncDatabase,
  uid: string,
  questionEventId: number
): BotItemAskWithdrawn | null {
  const row = db
    .prepare(
      `SELECT * FROM item_events WHERE item_uid = ? AND id > ? AND kind = 'status'
         AND json_extract(actor, '$.kind') = 'orca' AND json_extract(data, '$.cause') = 'withdrawn'
         AND EXISTS (SELECT 1 FROM json_each(data, '$.asked') WHERE value = ?)
       ORDER BY id DESC LIMIT 1`
    )
    .get(uid, questionEventId, questionEventId)
  return row === undefined ? null : botItemAskWithdrawnOf(eventRecordOf(row).data.withdrawn)
}

/** Refuses a reply to `questionEventId` once Orca withdrew that question; none named, none refused. */
export function assertNotWithdrawnReply(
  db: SyncDatabase,
  item: Pick<BotItemRecord, 'uid' | 'number'>,
  questionEventId: number | undefined
): void {
  const withdrawn =
    questionEventId === undefined ? null : botItemWithdrawalAfter(db, item.uid, questionEventId)
  if (withdrawn) {
    throw new BotItemError(
      'item_changed',
      `Orca withdrew this question on item ${item.number} — ${botItemAskWithdrawnWords(withdrawn)}. No reply needed; refresh to see the latest, or add a comment if you still want to weigh in.`
    )
  }
}
