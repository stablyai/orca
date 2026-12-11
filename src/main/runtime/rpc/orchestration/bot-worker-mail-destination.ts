import type { AgentStartDestination } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-start-journal'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'

/** A retry belongs to the chat epoch that first accepted it, even after that chat is cleared. */
export function workerMailDestination(
  db: OrchestrationDb,
  sessionRoot: string,
  receiptId: string,
  captured: AgentStartDestination | null,
  replayed: boolean
): AgentStartDestination | null {
  const select = db.db.prepare(
    `SELECT session_id, epoch, context_id FROM bot_worker_mail_destinations
     WHERE session_root = ? AND receipt_id = ?`
  )
  const existing = select.get(sessionRoot, receiptId)
  if (!existing) {
    if (replayed || !captured) {
      return null
    }
    db.db
      .prepare(`DELETE FROM bot_worker_mail_destinations
      WHERE created_at < datetime('now', '-30 days')`)
      .run()
    db.db
      .prepare(`INSERT OR IGNORE INTO bot_worker_mail_destinations
      (session_root, receipt_id, session_id, epoch, context_id) VALUES (?, ?, ?, ?, ?)`)
      .run(sessionRoot, receiptId, captured.sessionId, captured.epoch, captured.contextId)
  }
  const saved = existing ?? select.get(sessionRoot, receiptId)
  return typeof saved?.session_id === 'string' &&
    typeof saved.epoch === 'string' &&
    (saved.context_id === null || typeof saved.context_id === 'string')
    ? { sessionId: saved.session_id, epoch: saved.epoch, contextId: saved.context_id }
    : null
}
