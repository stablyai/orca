import type SyncDatabase from '../../../sqlite/sync-database'
import { isInjectedContextText } from './session-scanner-coda-sqlite'
import { codaRowText, readCodaRows } from './session-scanner-coda-rows'

/** Earliest non-injected user text, independent of the preview window. */
export function readCodaFirstUserPrompt(db: SyncDatabase, sessionId: string): string | null {
  const rows = readCodaRows(
    db,
    `SELECT id, role, content FROM messages
     WHERE session_id = ? AND role = 'user'
     ORDER BY application_position ASC, created_at ASC`,
    [sessionId]
  )
  for (const row of rows) {
    const text = codaRowText(row.role, row.content)
    if (!text.trim() || isInjectedContextText(text)) {
      continue
    }
    return text
  }
  return null
}
