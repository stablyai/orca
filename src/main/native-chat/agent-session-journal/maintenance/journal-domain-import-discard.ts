import { JOURNAL_EPOCH_TABLES } from './journal-domain-maintenance'
import { journalForkStageHeld } from '../forks/journal-fork-stage-state'
import type Database from '../../../sqlite/sync-database'

export type JournalDomainImportDiscard = { more: boolean; epoch: string | null }

export function journalRowSizeExpression(columns: readonly string[]): string {
  return columns.map((column) => `COALESCE(octet_length(${column}),0)`).join('+')
}

/** An unready import owns only these chat rows; profile metadata and ready chats are untouched. */
export function discardJournalDomainImportPage(
  db: Database.Database,
  sessionId: string
): JournalDomainImportDiscard {
  if (!db.isTransaction) {
    throw new Error('journal import discard requires its writer transaction')
  }
  if (journalForkStageHeld(db, sessionId)) {
    return { more: false, epoch: null }
  }
  const ready = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?').get(sessionId)
  if (ready?.epoch !== null && ready?.epoch !== undefined) {
    return { more: false, epoch: String(ready.epoch) }
  }
  return { more: deleteJournalDomainChatRowsPage(db, sessionId).more, epoch: null }
}

/** One bounded page (64 rows, 1 MB or 8 ms) of a chat's rows in every epoch, and the bytes it deleted. */
export function deleteJournalDomainChatRowsPage(
  db: Database.Database,
  sessionId: string
): { more: boolean; bytes: number } {
  const start = performance.now()
  let deleted = 0
  let bytes = 0
  for (const { name, key, payload } of JOURNAL_EPOCH_TABLES) {
    const columns = ['session_id', 'epoch', ...(key ? key.split(',') : [])]
    const sizes = journalRowSizeExpression([...columns, ...(payload ?? [])])
    const remove = db.prepare(
      `DELETE FROM ${name} WHERE ${columns.map((column) => `${column}=?`).join(' AND ')}`
    )
    const rows = db
      .prepare(`SELECT ${columns.join(',')},${sizes} AS work_bytes FROM ${name}
      WHERE session_id=? ORDER BY ${columns.slice(1).join(',')} LIMIT ?`)
      .all(sessionId, 64 - deleted)
    for (const row of rows) {
      const size = Number(row.work_bytes)
      if (deleted && bytes + size > 1024 * 1024) {
        return { more: true, bytes }
      }
      deleted += Number(remove.run(...columns.map((column) => row[column])).changes)
      bytes += size
      if (deleted === 64 || bytes >= 1024 * 1024 || performance.now() - start >= 8) {
        return { more: true, bytes }
      }
    }
  }
  return { more: false, bytes }
}
