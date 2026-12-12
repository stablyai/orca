import type { OrchestrationDb } from '../orchestration-db'

export const MESSAGE_ID_UPDATE_BATCH_SIZE = 500

/** The mailboxes whose unread mail these ids are, read before a consuming mutation marks them read. */
export function unreadMailboxesOf(db: OrchestrationDb, ids: string[]): string[] {
  if (ids.length === 0) {
    return []
  }
  const mailboxes = new Set<string>()
  for (const row of db.db
    .prepare(
      'SELECT DISTINCT to_handle FROM messages WHERE read = 0 AND id IN (SELECT value FROM json_each(?))'
    )
    .all(JSON.stringify(ids))) {
    if (typeof row?.to_handle === 'string') {
      mailboxes.add(row.to_handle)
    }
  }
  return [...mailboxes]
}
