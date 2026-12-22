import type Database from '../../sqlite/sync-database'
import type { PRReviewObservation } from './pr-review-observations'
import { numberColumn, textColumn, textColumnValues } from './pr-watch-sqlite-columns'
import { parsePRKey } from './pr-watch-types'

export function recordPRReviewObservations(
  db: Database.Database,
  prKey: string,
  posts: readonly PRReviewObservation[],
  chatIds: readonly string[]
): string[] {
  const pr = parsePRKey(prKey)
  if (!pr || posts.length === 0 || chatIds.length === 0) {
    return []
  }
  const insert = db.prepare(`
    INSERT OR IGNORE INTO pr_bot_post_deliveries (chat_id, pr_key, post_id, posted_at, text)
    SELECT DISTINCT chat_id, ?, ?, ?, ? FROM pr_chat_actions
    WHERE forge_host = ? AND owner = ? AND repo = ? AND number = ? AND observed_at <= ?
      AND chat_id IN (SELECT value FROM json_each(?))
    RETURNING chat_id
  `)
  const owed = new Set<string>()
  const recipients = JSON.stringify(chatIds)
  for (const post of posts) {
    const text = `New ${post.kind} by ${post.author} on ${pr.repo}#${pr.number}.\n${post.url}`
    const rows = insert.all(
      prKey,
      post.id,
      post.postedAt,
      text,
      pr.host,
      pr.owner,
      pr.repo,
      pr.number,
      post.postedAt,
      recipients
    )
    for (const chatId of textColumnValues(rows, 'chat_id')) {
      owed.add(chatId)
    }
  }
  return [...owed]
}

export function readPRReviewOwners(db: Database.Database, prKey: string, since: number): string[] {
  const pr = parsePRKey(prKey)
  return pr
    ? textColumnValues(
        db
          .prepare(`SELECT DISTINCT chat_id FROM pr_chat_actions
          WHERE forge_host = ? AND owner = ? AND repo = ? AND number = ? AND observed_at >= ?`)
          .all(pr.host, pr.owner, pr.repo, pr.number, since),
        'chat_id'
      )
    : []
}

export function readPRReviewWatchChatIds(db: Database.Database): string[] {
  return textColumnValues(
    db.prepare('SELECT DISTINCT chat_id FROM pr_bot_post_deliveries').all(),
    'chat_id'
  )
}

export function readOldestPRReviewDelivery(db: Database.Database, chatId: string) {
  const row = db
    .prepare(`
    SELECT id, pr_key, post_id, posted_at, text FROM pr_bot_post_deliveries
    WHERE chat_id = ? AND item_id IS NULL ORDER BY posted_at, id LIMIT 1
  `)
    .get(chatId)
  if (!row) {
    return null
  }
  const eventId = numberColumn(row, 'id')
  const prKey = textColumn(row, 'pr_key')
  const postId = textColumn(row, 'post_id')
  const completedAt = numberColumn(row, 'posted_at')
  const text = textColumn(row, 'text')
  return eventId !== null &&
    prKey !== null &&
    postId !== null &&
    completedAt !== null &&
    text !== null
    ? { verdict: 'review-post' as const, eventId, prKey, postId, completedAt, text }
    : null
}

export function markPRReviewDelivered(
  db: Database.Database,
  chatId: string,
  eventId: number,
  itemId: string
): void {
  db.prepare('UPDATE pr_bot_post_deliveries SET item_id = ? WHERE chat_id = ? AND id = ?').run(
    itemId,
    chatId,
    eventId
  )
}

export function deletePRReviewDeliveries(db: Database.Database, chatIds: readonly string[]): void {
  const remove = db.prepare('DELETE FROM pr_bot_post_deliveries WHERE chat_id = ?')
  for (const chatId of chatIds) {
    remove.run(chatId)
  }
}

export function hasPRReviewDelivery(db: Database.Database, chatId: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM pr_bot_post_deliveries WHERE chat_id = ? AND item_id IS NULL LIMIT 1')
      .get(chatId) !== undefined
  )
}

export function readPRReviewDeliveryChatIds(db: Database.Database): string[] {
  return textColumnValues(
    db.prepare('SELECT DISTINCT chat_id FROM pr_bot_post_deliveries WHERE item_id IS NULL').all(),
    'chat_id'
  )
}
