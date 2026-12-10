// Read inside an item write's transaction: whether Orca's line for `why` may go on an item still in
// the Needs you wait its caller read. A wait is bounded by status events: every move into or out of
// Needs you, asking again included, appends one, so any status event since the read means that wait
// ended or was replaced, and a line after the last move to Needs you means this wait already has one.
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemRecord } from './bot-items-schema'

/** Always without `readAt`; with it (the item's lastEventId when read waiting in Needs you), only
 *  while it is still in that wait and has no Orca line for `why` yet. */
export function mayAddOrcaLine(
  db: SyncDatabase,
  item: BotItemRecord,
  why: string,
  readAt?: number
): boolean {
  if (readAt === undefined) {
    return true
  }
  if (item.status !== 'needs_you') {
    return false
  }
  const moved = db
    .prepare(`SELECT 1 FROM item_events WHERE item_uid = ? AND kind = 'status' AND id > ? LIMIT 1`)
    .get(item.uid, readAt)
  if (moved !== undefined) {
    return false
  }
  const said = db
    .prepare(
      `SELECT 1 FROM item_events WHERE item_uid = ? AND kind = 'commented'
         AND json_extract(actor, '$.kind') = 'orca' AND json_extract(actor, '$.why') = ?
         AND id > COALESCE((SELECT MAX(id) FROM item_events WHERE item_uid = ? AND kind = 'status'
           AND json_extract(data, '$.to') = 'needs_you'), 0) LIMIT 1`
    )
    .get(item.uid, why, item.uid)
  return said === undefined
}
