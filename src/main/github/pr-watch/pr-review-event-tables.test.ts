import { expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import {
  markPRReviewDelivered,
  readOldestPRPendingReviewDelivery,
  recordPRReviews,
  type PRReviewRead
} from './pr-review-event-tables'
import { deletePRWatchChats, ensurePRWatchTables, insertPRChatAction } from './pr-watch-tables'

const prKey = 'github.com/acme/shop#12'

function review(reviewId: number, submittedAt: number): PRReviewRead {
  return { reviewId, verdict: 'changes_requested', reviewer: 'octocat', comments: 3, submittedAt }
}

function chatOpenedPR(db: SyncDatabase, chatId: string, observedAt: number): void {
  insertPRChatAction(db, {
    chatId,
    anchor: { itemId: `${chatId}-call`, revision: 1 },
    forgeHost: 'github.com',
    owner: 'acme',
    repo: 'shop',
    number: 12,
    kind: 'opened',
    headSha: null,
    observedAt
  })
}

it('reports each review submitted after a chat acted on its PR once, and never replays the history', () => {
  const db = new SyncDatabase(':memory:')
  ensurePRWatchTables(db)
  chatOpenedPR(db, 'chat-a', 1_000)

  // The first read is the baseline: a review already there when the watch looked is no news.
  expect(recordPRReviews(db, { prKey, reviews: [review(1, 1_500)], observedAt: 2_000 })).toEqual([])
  expect(readOldestPRPendingReviewDelivery(db, 'chat-a')).toBeNull()

  // A new review reaches the chat that acted before it; the next read lists it again, as GitHub does.
  expect(
    recordPRReviews(db, { prKey, reviews: [review(1, 1_500), review(2, 3_000)], observedAt: 3_100 })
  ).toEqual(['chat-a'])
  expect(
    recordPRReviews(db, { prKey, reviews: [review(1, 1_500), review(2, 3_000)], observedAt: 3_200 })
  ).toEqual([])
  const pending = readOldestPRPendingReviewDelivery(db, 'chat-a')
  expect(pending?.reviewId).toBe(2)
  markPRReviewDelivered(db, 'chat-a', pending!.eventId, 'item')
  expect(readOldestPRPendingReviewDelivery(db, 'chat-a')).toBeNull()

  // A chat that only acted after a review does not get it.
  chatOpenedPR(db, 'chat-b', 4_000)
  expect(recordPRReviews(db, { prKey, reviews: [review(3, 3_900)], observedAt: 4_100 })).toEqual([
    'chat-a'
  ])

  // While another chat still owns the PR, a gone chat's cleanup keeps the reviews already seen.
  deletePRWatchChats(db, ['chat-a'])
  expect(
    recordPRReviews(db, {
      prKey,
      reviews: [review(1, 1_500), review(2, 3_000), review(3, 3_900)],
      observedAt: 5_000
    })
  ).toEqual([])
  db.close()
})
