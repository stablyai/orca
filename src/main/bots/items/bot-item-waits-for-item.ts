// An item waiting for another: a Waiting item's `item:<n>` link. The other's close is said on it once.
// In any other status such a link only relates the two.

/** Why Orca commented: an item this one waited for closed. */
export const BOT_ITEM_WAITED_FOR_CLOSED_WHY = 'waited_for_closed'

const waitsFor = (statuses: string): string => `(items.status = 'waiting' AND EXISTS (
  SELECT 1 FROM item_links AS link JOIN items AS target ON target.number = CAST(link.ref AS INTEGER)
   WHERE link.item_uid = items.uid AND link.kind = 'item' AND target.status IN (${statuses})))`

/** Whether the row `items` waits for an item that is open and not put off. */
export const WAITS_FOR_ITEM_SQL = waitsFor(`'working', 'waiting', 'needs_you'`)

/** Whether any item it waits for has yet to close. */
export const WAITS_FOR_CLOSE_SQL = waitsFor(`'planned', 'working', 'waiting', 'needs_you'`)

const toldClosed = (column: string): string => `(SELECT MAX(told.${column}) FROM item_events told
  WHERE told.item_uid = items.uid AND told.id > items.wait_event
    AND json_extract(told.actor, '$.why') = '${BOT_ITEM_WAITED_FOR_CLOSED_WHY}')`

/** The event that last told the row `items`, in this wait, that one closed, and when; null if none did. */
export const TOLD_CLOSED_SQL = toldClosed('id')
export const TOLD_CLOSED_AT_SQL = toldClosed('created_at')

/** How many of those that waited for one item its close names. */
export const WAITERS_NAMED = 5

/** Which items waited for item `closed`, in one line however many. */
export function waitersLine(closed: number, waiters: readonly number[]): string {
  if (waiters.length === 1) {
    return `Item ${waiters[0]} was waiting for this.`
  }
  const named = waiters.slice(0, WAITERS_NAMED).join(', ')
  const more = waiters.length - WAITERS_NAMED
  return more > 0
    ? `Items ${named} and ${more} more were waiting for this. List them: \`orca bot item list --link item:${closed} --status waiting\`.`
    : `Items ${named} were waiting for this.`
}
