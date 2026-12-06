import type Database from '../../sqlite/sync-database'
import type { JournalItemRevision } from './journal-reads'
import { hasJournalTextTailTable } from './journal-text-tail'

/**
 * The revision a whole read hydrates, from columns alone: a text-tail append bumps `revision` to its
 * row's seq, and a whole read takes the newest tail seq past the payload's (a payload rewrite drops
 * the tail), so the greater of the two is that revision.
 */
export function readJournalItemRevisions(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  itemIds: readonly string[]
): JournalItemRevision[] {
  const tail = hasJournalTextTailTable(db)
    ? `MAX(item.revision, COALESCE((SELECT MAX(seq) FROM journal_text_tail
        WHERE session_id=?2 AND epoch=?3 AND item_id=target.id), 0))`
    : 'item.revision'
  return db
    .prepare(`WITH target AS (SELECT wanted.key AS position, wanted.value AS item_id,
        COALESCE(alias.item_id, wanted.value) AS id FROM json_each(?1) wanted
        LEFT JOIN journal_item_aliases alias
          ON alias.session_id=?2 AND alias.epoch=?3 AND alias.provider_item_id=wanted.value)
      SELECT target.item_id, target.id AS canonical_item_id,
        CASE WHEN item.hidden=0 THEN ${tail} END AS revision,
        item.hidden=1 OR EXISTS(SELECT 1 FROM journal_item_tombstones
          WHERE session_id=?2 AND epoch=?3 AND item_id=target.id) AS removed
      FROM target LEFT JOIN journal_items item
        ON item.session_id=?2 AND item.epoch=?3 AND item.item_id=target.id
      ORDER BY target.position`)
    .all(JSON.stringify(itemIds), ...prefix)
    .map((row) => ({
      itemId: String(row.item_id),
      canonicalItemId: String(row.canonical_item_id),
      revision: row.revision === null ? null : Number(row.revision),
      removed: Boolean(row.removed)
    }))
}
