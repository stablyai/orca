import type Database from '../../sqlite/sync-database'
import type { JournalRetiredHead } from './journal-sql-database-read'

/** One page of chats waiting to retire, up to the highest key pending when the pass began. */
export function readJournalRetiredHeads(
  db: Database.Database,
  after: string | null,
  throughCursor: string | null
): { kind: 'retired-heads'; heads: JournalRetiredHead[]; through: string | null } {
  // A pass ends at the highest key pending when it began, so later arrivals can't extend it.
  const through =
    throughCursor ??
    db.prepare('SELECT max(session_id) AS through FROM journal_retire_pending').get()?.through
  if (through === null || through === undefined) {
    return { kind: 'retired-heads', heads: [], through: null }
  }
  // The first page has no lower bound; later pages keep an indexed range from the cursor.
  const lowerBound = after === null ? '' : 'pending.session_id>? AND '
  const rows = db
    .prepare(`SELECT pending.session_id,pending.generation,head.epoch FROM journal_retire_pending AS pending
      LEFT JOIN journal_chat_state AS head ON head.session_id=pending.session_id
      WHERE ${lowerBound}pending.session_id<=? ORDER BY pending.session_id LIMIT 16`)
    .all(...(after === null ? [through] : [after, through]))
  return {
    kind: 'retired-heads',
    through: String(through),
    heads: rows.map((row) => ({
      sessionId: String(row.session_id),
      epoch: row.epoch === null || row.epoch === undefined ? null : String(row.epoch),
      generation: Number(row.generation)
    }))
  }
}
