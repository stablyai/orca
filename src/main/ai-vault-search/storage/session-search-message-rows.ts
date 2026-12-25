import type SyncDatabase from '../../sqlite/sync-database'
import type { TranscriptMessage } from '../../ai-vault/transcripts/session-transcript-consumers'
import { identifierShadowText } from './session-search-identifier-split'
import { cjkMessageTokens, hasCjk } from './session-search-cjk'

type InsertMessageStatements = {
  insertMessage: ReturnType<SyncDatabase['prepare']>
  insertCjk?: ReturnType<SyncDatabase['prepare']>
  cjkCharsUntilAnalysis: number
  insertFts: ReturnType<SyncDatabase['prepare']>
}

type DeleteMessageStatements = {
  selectMessageIds: ReturnType<SyncDatabase['prepare']>
  deleteFts: ReturnType<SyncDatabase['prepare']>
  deleteMessage: ReturnType<SyncDatabase['prepare']>
}

// Reuse compiled sqlite3_stmt handles per database to avoid native statement churn across thousands of indexed messages.
const insertStatementsByDb = new WeakMap<SyncDatabase, InsertMessageStatements>()
const deleteStatementsByDb = new WeakMap<SyncDatabase, DeleteMessageStatements>()

/** Insert metadata and FTS content together in the caller’s transaction. */
export function insertSearchMessage(
  db: SyncDatabase,
  sessionId: number,
  message: TranscriptMessage
): void {
  let stmts = insertStatementsByDb.get(db)
  if (!stmts) {
    stmts = {
      cjkCharsUntilAnalysis: 256 * 1024,
      insertMessage: db.prepare(
        'INSERT INTO messages(session_row_id, role, ts, text_truncated) VALUES (?, ?, ?, ?)'
      ),
      insertFts: db.prepare(
        'INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers) VALUES (?,?,?,?,?)'
      )
    }
    insertStatementsByDb.set(db, stmts)
  }
  const text = message.text
  const id = stmts.insertMessage.run(
    sessionId,
    message.role,
    message.timestamp,
    message.textTruncated ? 1 : 0
  ).lastInsertRowid
  const user = message.role === 'user' ? text : ''
  const assistant = message.role === 'assistant' ? text : ''
  const tool = message.role === 'tool' ? text : ''
  stmts.insertFts.run(id, user, assistant, tool, identifierShadowText(text))
  if (message.role !== 'tool' && hasCjk(text)) {
    stmts.insertCjk ??= db.prepare(
      'INSERT INTO messages_cjk_fts(rowid, user_text, assistant_text) VALUES (?, ?, ?)'
    )
    const terms = cjkMessageTokens(text)
    stmts.insertCjk.run(id, user ? terms : '', assistant ? terms : '')
    if (stmts.cjkCharsUntilAnalysis > 0) {
      stmts.cjkCharsUntilAnalysis -= text.length
      if (stmts.cjkCharsUntilAnalysis <= 0) {
        refreshCjkEstimate(db)
      }
    }
  }
}

// CJK imports can start long after the primary index grows. Only analyze a small, growing table.
function refreshCjkEstimate(db: SyncDatabase): void {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'").get()) {
    return
  }
  const stale = db.prepare(`
    SELECT 1 FROM sqlite_stat1
    WHERE tbl = 'messages_cjk_fts_data' AND idx IS NULL AND CAST(stat AS INTEGER) < 9
      AND EXISTS (SELECT 1 FROM messages_cjk_fts_data LIMIT 1 OFFSET 8)
      AND NOT EXISTS (SELECT 1 FROM messages_cjk_fts_data LIMIT 1 OFFSET 512)
  `)
  try {
    if (stale.get()) {
      db.exec('ANALYZE messages_cjk_fts_data')
    }
  } finally {
    stale.close?.()
  }
}

/** Delete matching metadata and FTS rows in the caller’s transaction; limit retention work per step. */
export function deleteSearchMessages(db: SyncDatabase, sessionId: number, limit = -1): number {
  let stmts = deleteStatementsByDb.get(db)
  if (!stmts) {
    stmts = {
      selectMessageIds: db.prepare('SELECT id FROM messages WHERE session_row_id = ? LIMIT ?'),
      deleteFts: db.prepare('DELETE FROM messages_fts WHERE rowid = ?'),
      deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?')
    }
    deleteStatementsByDb.set(db, stmts)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT id FROM messages returns rows with numeric id.
  const ids = stmts.selectMessageIds.all(sessionId, limit) as { id: number }[]
  for (const { id } of ids) {
    stmts.deleteFts.run(id)
    stmts.deleteMessage.run(id)
  }
  return ids.length
}
