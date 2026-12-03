import type Database from '../../sqlite/sync-database'

export function ensureJournalProviderCompactions(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS journal_provider_compactions (
    session_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    provider_root TEXT NOT NULL,
    item_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    PRIMARY KEY(session_id,epoch,item_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS journal_provider_compactions_latest
    ON journal_provider_compactions(session_id,epoch,provider_root,sequence DESC);`)
}

export function recordJournalProviderCompaction(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  root: string,
  itemId: string,
  sequence: number
): void {
  db.prepare(`INSERT OR IGNORE INTO journal_provider_compactions
    (session_id,epoch,provider_root,item_id,sequence) VALUES(?,?,?,?,?)`).run(
    target.sessionId,
    target.epoch,
    root,
    itemId,
    sequence
  )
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
