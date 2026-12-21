import type Database from '../../sqlite/sync-database'
import { numberColumn, textColumn, textColumnValues } from './pr-watch-sqlite-columns'
import { parsePRKey } from './pr-watch-types'

export type PRCloseDelivery = {
  eventId: number
  prKey: string
  completedAt: number
  verdict: 'closed-unmerged'
}

export function recordPRClose(db: Database.Database, prKey: string, closedAt: number): string[] {
  const pr = parsePRKey(prKey)
  if (!pr) {
    return []
  }
  db.prepare(
    `INSERT OR IGNORE INTO pr_close_deliveries (chat_id, pr_key, closed_at)
     SELECT DISTINCT chat_id, ?, ? FROM pr_chat_actions
     WHERE forge_host = ? AND owner = ? AND repo = ? AND number = ? AND observed_at < ?`
  ).run(prKey, closedAt, pr.host, pr.owner, pr.repo, pr.number, closedAt)
  return textColumnValues(
    db
      .prepare(
        'SELECT chat_id FROM pr_close_deliveries WHERE pr_key = ? AND closed_at = ? AND item_id IS NULL'
      )
      .all(prKey, closedAt),
    'chat_id'
  )
}

export function deletePRCloseDeliveries(db: Database.Database, chatIds: readonly string[]): void {
  const remove = db.prepare('DELETE FROM pr_close_deliveries WHERE chat_id = ?')
  for (const chatId of chatIds) {
    remove.run(chatId)
  }
}

export function readOldestPRCloseDelivery(
  db: Database.Database,
  chatId: string
): PRCloseDelivery | null {
  const row = db
    .prepare(
      `SELECT id, pr_key, closed_at FROM pr_close_deliveries
       WHERE chat_id = ? AND item_id IS NULL ORDER BY closed_at, id LIMIT 1`
    )
    .get(chatId)
  if (!row) {
    return null
  }
  const eventId = numberColumn(row, 'id')
  const prKey = textColumn(row, 'pr_key')
  const completedAt = numberColumn(row, 'closed_at')
  return eventId !== null && prKey !== null && completedAt !== null
    ? { eventId, prKey, completedAt, verdict: 'closed-unmerged' }
    : null
}

export function hasPRCloseDelivery(db: Database.Database, chatId: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM pr_close_deliveries WHERE chat_id = ? AND item_id IS NULL LIMIT 1')
      .get(chatId) !== undefined
  )
}

export function readPRCloseDeliveryChatIds(db: Database.Database): string[] {
  return textColumnValues(
    db.prepare('SELECT DISTINCT chat_id FROM pr_close_deliveries WHERE item_id IS NULL').all(),
    'chat_id'
  )
}

export function markPRCloseDeliveryDelivered(
  db: Database.Database,
  chatId: string,
  eventId: number,
  itemId: string
): void {
  db.prepare('UPDATE pr_close_deliveries SET item_id = ? WHERE chat_id = ? AND id = ?').run(
    itemId,
    chatId,
    eventId
  )
}
