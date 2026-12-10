// Read inside an item write's transaction: whether Orca's line for `why` is still the first since
// the item began waiting on its open ask, so racing writers, or an ask replaced meanwhile, never add
// a second or a stale one. That start is the later of the question and the move to Needs you: a
// partly answered ask can stay open in a Needs you with no question.
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemRecord } from './bot-items-schema'

/** Always without `ask`; with it, only while the item still waits in Needs you on that ask and no
 *  Orca line for `why` follows the start of that wait. */
export function mayAddOrcaLine(
  db: SyncDatabase,
  item: BotItemRecord,
  why: string,
  ask?: number | null
): boolean {
  if (ask === undefined) {
    return true
  }
  if (item.status !== 'needs_you' || item.questionEvent !== ask) {
    return false
  }
  const said = db
    .prepare(
      `SELECT 1 FROM item_events WHERE item_uid = ? AND id > MAX(?, COALESCE((SELECT MAX(id)
           FROM item_events WHERE item_uid = ? AND kind = 'status'
           AND json_extract(data, '$.to') = 'needs_you'), 0))
         AND kind = 'commented' AND json_extract(actor, '$.kind') = 'orca'
         AND json_extract(actor, '$.why') = ? LIMIT 1`
    )
    .get(item.uid, ask ?? 0, item.uid, why)
  return said === undefined
}
