// Read inside an item write's transaction: whether Orca's line for `why` is still the first since
// the ask it answers, so racing writers, or an ask replaced meanwhile, never add a second or a stale one.
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemRecord } from './bot-items-schema'

/** Always without `ask`; with it, only while the item still waits in Needs you on that ask and no
 *  Orca line for `why` follows it. */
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
      `SELECT 1 FROM item_events WHERE item_uid = ? AND id > ? AND kind = 'commented'
         AND json_extract(actor, '$.kind') = 'orca' AND json_extract(actor, '$.why') = ? LIMIT 1`
    )
    .get(item.uid, ask ?? 0, why)
  return said === undefined
}
