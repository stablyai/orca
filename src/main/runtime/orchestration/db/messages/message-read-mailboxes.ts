import type { OrchestrationDb } from '../orchestration-db'

export const MESSAGE_ID_UPDATE_BATCH_SIZE = 500

// Keep small reads on direct binds without a statement per possible page length.
export function messageIdBindings(ids: readonly string[]): {
  idSet: string
  params: readonly string[]
} {
  return ids.length <= 8
    ? { idSet: ids.map(() => '?').join(','), params: ids }
    : { idSet: 'SELECT value FROM json_each(?)', params: [JSON.stringify(ids)] }
}

/** The mailboxes whose unread mail these ids are, read before a consuming mutation marks them read. */
export function unreadMailboxesOf(db: OrchestrationDb, ids: string[]): string[] {
  const mailboxes = new Set<string>()
  for (let offset = 0; offset < ids.length; offset += MESSAGE_ID_UPDATE_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + MESSAGE_ID_UPDATE_BATCH_SIZE)
    const { idSet, params } = messageIdBindings(batch)
    for (const row of db.db
      .prepare(`SELECT DISTINCT to_handle FROM messages WHERE read = 0 AND id IN (${idSet})`)
      .all(...params)) {
      if (typeof row?.to_handle === 'string') {
        mailboxes.add(row.to_handle)
      }
    }
  }
  return [...mailboxes]
}
