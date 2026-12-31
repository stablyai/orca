// An item waiting for another: a Waiting item's `item:<n>` link. While that item is open it is what the
// wait stands on; its close is said on the waiting item. In any other status such a link only relates them.

/** Why Orca commented: an item this one waited for closed. */
export const BOT_ITEM_WAITED_FOR_CLOSED_WHY = 'waited_for_closed'

/** Whether the row `items` waits for an open item. One in a circle of waits doesn't: nothing in it closes. */
export const WAITS_FOR_OPEN_ITEM_SQL = `(items.status = 'waiting' AND EXISTS (
  WITH RECURSIVE waits(item_uid, on_uid) AS (
    SELECT waiting.uid, target.uid FROM items AS waiting
      JOIN item_links AS link ON link.item_uid = waiting.uid AND link.kind = 'item'
      JOIN items AS target ON target.number = CAST(link.ref AS INTEGER)
     WHERE waiting.status = 'waiting' AND target.status NOT IN ('done', 'canceled')
  ), reached(first_uid, uid) AS (
    SELECT on_uid, on_uid FROM waits WHERE item_uid = items.uid
    UNION
    SELECT reached.first_uid, waits.on_uid FROM reached JOIN waits ON waits.item_uid = reached.uid
  )
  SELECT 1 FROM reached GROUP BY first_uid HAVING SUM(uid = items.uid) = 0
))`
