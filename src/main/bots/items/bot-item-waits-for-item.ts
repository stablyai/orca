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

/** When the row `items` last heard, in this wait, that one closed; null if it hasn't. */
export const TOLD_CLOSED_AT_SQL = `(SELECT MAX(told.created_at) FROM item_events told
  WHERE told.item_uid = items.uid AND told.id > items.wait_event
    AND json_extract(told.actor, '$.why') = '${BOT_ITEM_WAITED_FOR_CLOSED_WHY}')`
