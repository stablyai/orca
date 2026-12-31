// An item waiting for another: a Waiting item's `item:<n>` link. The other's close is said on it once.
// In any other status such a link only relates the two.

/** Why Orca commented: an item this one waited for closed. */
export const BOT_ITEM_WAITED_FOR_CLOSED_WHY = 'waited_for_closed'

/** Whether the row `items` waits for an item that is open and not put off. */
export const WAITS_FOR_ITEM_SQL = `(items.status = 'waiting' AND EXISTS (
  SELECT 1 FROM item_links AS link JOIN items AS target ON target.number = CAST(link.ref AS INTEGER)
   WHERE link.item_uid = items.uid AND link.kind = 'item'
     AND target.status IN ('working', 'waiting', 'needs_you')))`
