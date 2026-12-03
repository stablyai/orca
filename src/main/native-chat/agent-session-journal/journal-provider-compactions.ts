import type Database from '../../sqlite/sync-database'
import { appendJournalSqlEvent } from './journal-sql-event-tail'

export function recordJournalProviderCompaction(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  root: string,
  itemId: string,
  sequence: number
): boolean {
  const result = db
    .prepare(`INSERT OR IGNORE INTO journal_provider_compactions
    (session_id,epoch,provider_root,item_id,sequence) VALUES(?,?,?,?,?)`)
    .run(target.sessionId, target.epoch, root, itemId, sequence)
  return Number(result.changes) > 0
}

/** A Claude command may lose its result frame after its confirmed boundary. Save only the evidence. */
export function applyJournalProviderCompactionEvidence(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  { root, itemId }: { root: string; itemId: string },
  { sequence, fence, savedAt }: { sequence: number; fence: number; savedAt: number }
): boolean {
  if (!recordJournalProviderCompaction(db, target, root, itemId, sequence)) {
    return false
  }
  appendJournalSqlEvent(
    db,
    target,
    sequence,
    savedAt,
    { items: [], submissions: [], cards: [] },
    { fence, observedAt: 0 }
  )
  return true
}

/** The status row can be revised on replay; only the first confirmed write advances this cut. */
export function readJournalProviderCompaction(
  db: Database.Database,
  sessionId: string,
  root: string
): string | null {
  const row = db
    .prepare(`SELECT boundary.epoch,boundary.sequence FROM journal_chat_state AS chat
    JOIN journal_provider_compactions AS boundary USING(session_id,epoch)
    WHERE chat.session_id=? AND boundary.provider_root=? AND boundary.sequence>chat.context_boundary
    ORDER BY boundary.sequence DESC LIMIT 1`)
    .get(sessionId, root)
  return row ? JSON.stringify([row.epoch, row.sequence]) : null
}
