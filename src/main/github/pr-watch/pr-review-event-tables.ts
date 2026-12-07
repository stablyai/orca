import type Database from '../../sqlite/sync-database'
import { pullRequestKey } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { PullRequestReviewVerdict } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-review'
import { numberColumn, textColumn, textColumnValues } from './pr-watch-sqlite-columns'
import { PR_KEY_SQL, type PRChatAction } from './pr-watch-tables'
import { parsePRKey } from './pr-watch-types'

/** A submitted review as GitHub lists it on the pull request. */
export type PRReviewRead = {
  reviewId: number
  verdict: PullRequestReviewVerdict
  reviewer: string
  comments: number
  submittedAt: number
}

export type PRPendingReviewDelivery = {
  eventId: number
  prKey: string
  reviewId: number
  verdict: PullRequestReviewVerdict
  reviewer: string
  comments: number
  observedAt: number
}

function verdictOf(value: string | null): PullRequestReviewVerdict | null {
  return value === 'approved' || value === 'changes_requested' || value === 'commented'
    ? value
    : null
}

/**
 * Records the reviews a read found. The first read of a PR is its baseline: what it lists was there
 * before the watch looked, so it becomes no line. A later read's new reviews are owed to every chat
 * that had acted on the PR by the time the review was submitted. Returns those chats.
 */
export function recordPRReviews(
  db: Database.Database,
  read: { prKey: string; reviews: readonly PRReviewRead[]; observedAt: number }
): string[] {
  const baselined =
    db.prepare('SELECT 1 FROM pr_review_baselines WHERE pr_key = ?').get(read.prKey) !== undefined
  const insert = db.prepare(
    `INSERT OR IGNORE INTO pr_review_events
      (pr_key, review_id, verdict, reviewer, comments, submitted_at, observed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const pr = parsePRKey(read.prKey)
  const { match, params } = pr
    ? {
        match: 'forge_host = ? AND owner = ? AND repo = ? AND number = ?',
        params: [pr.host, pr.owner, pr.repo, pr.number]
      }
    : { match: `${PR_KEY_SQL} = ?`, params: [read.prKey] }
  const owners = db.prepare(
    `SELECT DISTINCT chat_id FROM pr_chat_actions WHERE ${match} AND observed_at <= ?`
  )
  const deliver = db.prepare(
    "INSERT OR IGNORE INTO pr_review_deliveries (chat_id, event_id, state) VALUES (?, ?, 'pending')"
  )
  const owed = new Set<string>()
  for (const review of read.reviews) {
    const inserted = insert.run(
      read.prKey,
      review.reviewId,
      review.verdict,
      review.reviewer,
      review.comments,
      review.submittedAt,
      read.observedAt
    )
    if (!baselined || Number(inserted.changes) === 0) {
      continue
    }
    const eventId = Number(inserted.lastInsertRowid)
    for (const chatId of textColumnValues(owners.all(...params, review.submittedAt), 'chat_id')) {
      deliver.run(chatId, eventId)
      owed.add(chatId)
    }
  }
  if (!baselined) {
    db.prepare('INSERT OR IGNORE INTO pr_review_baselines (pr_key, read_at) VALUES (?, ?)').run(
      read.prKey,
      read.observedAt
    )
  }
  return [...owed]
}

/**
 * A chat's action can settle after a read already recorded a review submitted since the chat acted;
 * that review is owed to it too. The baseline read's reviews share its read_at and stay history.
 */
export function owePRReviewsSinceAction(db: Database.Database, action: PRChatAction): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO pr_review_deliveries (chat_id, event_id, state)
        SELECT ?, e.id, 'pending' FROM pr_review_events e
          JOIN pr_review_baselines b ON b.pr_key = e.pr_key
          WHERE e.pr_key = ? AND e.submitted_at >= ? AND e.observed_at > b.read_at`
    )
    .run(action.chatId, pullRequestKey(action), action.observedAt)
  return Number(result.changes) > 0
}

export function readOldestPRPendingReviewDelivery(
  db: Database.Database,
  chatId: string
): PRPendingReviewDelivery | null {
  const row = db
    .prepare(
      `SELECT e.id, e.pr_key, e.review_id, e.verdict, e.reviewer, e.comments, e.observed_at
        FROM pr_review_deliveries d JOIN pr_review_events e ON e.id = d.event_id
        WHERE d.chat_id = ? AND d.state = 'pending' ORDER BY e.id LIMIT 1`
    )
    .get(chatId)
  if (!row) {
    return null
  }
  const eventId = numberColumn(row, 'id')
  const prKey = textColumn(row, 'pr_key')
  const reviewId = numberColumn(row, 'review_id')
  const verdict = verdictOf(textColumn(row, 'verdict'))
  const reviewer = textColumn(row, 'reviewer')
  const comments = numberColumn(row, 'comments')
  const observedAt = numberColumn(row, 'observed_at')
  return eventId !== null &&
    prKey !== null &&
    reviewId !== null &&
    verdict !== null &&
    reviewer !== null &&
    comments !== null &&
    observedAt !== null
    ? { eventId, prKey, reviewId, verdict, reviewer, comments, observedAt }
    : null
}

export function markPRReviewDelivered(
  db: Database.Database,
  chatId: string,
  eventId: number,
  itemId: string
): void {
  db.prepare(
    "UPDATE pr_review_deliveries SET state = 'delivered', item_id = ? WHERE chat_id = ? AND event_id = ?"
  ).run(itemId, chatId, eventId)
}

export function hasPRPendingReviewDelivery(db: Database.Database, chatId: string): boolean {
  return (
    db
      .prepare("SELECT 1 FROM pr_review_deliveries WHERE chat_id = ? AND state = 'pending' LIMIT 1")
      .get(chatId) !== undefined
  )
}

export function readPRPendingReviewDeliveryChatIds(db: Database.Database): string[] {
  return textColumnValues(
    db.prepare("SELECT DISTINCT chat_id FROM pr_review_deliveries WHERE state = 'pending'").all(),
    'chat_id'
  )
}
