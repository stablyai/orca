// Journal SQL worker side of the PR watch: only the journal's reader and writer workers import it,
// so its synchronous SQLite stays off the event loop.
import type Database from '../../sqlite/sync-database'
import {
  readDuePRPendingActions,
  nextPRPendingActionAt,
  deferPRPendingAction
} from './pr-pending-actions'
import {
  activeSavedPRWatches,
  retireInactiveCurrentPRHeads,
  settlePRPendingObligations,
  recordPRHeadObservation
} from './pr-head-evaluation'
import {
  readPRPendingHeads,
  readOldestPRPendingDelivery,
  hasPRPendingDelivery,
  readPRPendingDeliveryChatIds,
  markPRDeliveryDelivered,
  endPRWatchState,
  deletePRMovedHeads,
  deletePRPendingHead
} from './pr-check-event-tables'
import { deletePRWatchChats, readPRWatchChatIds, readPRChatActions } from './pr-watch-tables'
import {
  hasPRPendingReviewDelivery,
  markPRReviewDelivered,
  readOldestPRPendingReviewDelivery,
  readPRPendingReviewDeliveryChatIds,
  recordPRReviews
} from './pr-review-event-tables'
import { pullRequestKey } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type {
  PRWatchEffect,
  PRWatchEffectValues,
  PRWatchRead,
  PRWatchReadValues
} from './pr-watch-storage'

export function readPRWatchStorage(
  db: Database.Database,
  operation: PRWatchRead
): PRWatchReadValues[PRWatchRead['kind']] {
  switch (operation.kind) {
    case 'due':
      return readDuePRPendingActions(db, operation.now, operation.limit, operation.running)
    case 'next':
      return nextPRPendingActionAt(db, operation.after)
    case 'heads':
      return readPRPendingHeads(db, operation.prKey)
    case 'oldest-delivery':
      return readOldestPRPendingDelivery(db, operation.chatId)
    case 'oldest-review-delivery':
      return readOldestPRPendingReviewDelivery(db, operation.chatId)
    case 'has-delivery':
      return (
        hasPRPendingDelivery(db, operation.chatId) ||
        hasPRPendingReviewDelivery(db, operation.chatId)
      )
    case 'owed-chats':
      return [
        ...new Set([...readPRPendingDeliveryChatIds(db), ...readPRPendingReviewDeliveryChatIds(db)])
      ]
    case 'watch-chats':
      return readPRWatchChatIds(db)
  }
}

/** Called inside the existing writer transaction; the wrappers join it without another BEGIN. */
export function applyPRWatchStorage(
  db: Database.Database,
  operation: PRWatchEffect
): PRWatchEffectValues[PRWatchEffect['kind']] {
  if (!db.isTransaction) {
    throw new Error('PR-watch effect requires its writer transaction')
  }
  switch (operation.kind) {
    case 'active':
      return activeSavedPRWatches(db, operation.now, operation.windowMs)
    case 'retire':
      return retireInactiveCurrentPRHeads(db, operation.now, operation.windowMs, operation.held)
    case 'settle':
      return settlePRPendingObligations(db, operation.row, operation.indices, operation.verified)
    case 'head':
      return recordPRHeadObservation(db, operation.read)
    case 'defer':
      return deferPRPendingAction(db, operation.row, operation.nextAt)
    case 'delivered':
      return markPRDeliveryDelivered(db, operation.chatId, operation.eventId, operation.itemId)
    case 'reviews':
      return recordPRReviews(db, operation.read)
    case 'review-delivered':
      return markPRReviewDelivered(db, operation.chatId, operation.eventId, operation.itemId)
    case 'end':
      return endPRWatchState(db, operation.prKey)
    case 'delete-moved':
      return deletePRMovedHeads(db, operation.prKey)
    case 'delete-head':
      return deletePRPendingHead(db, operation.prKey, operation.headSha)
    case 'delete-chats':
      deletePRWatchChats(db, operation.chatIds)
      return [...new Set(readPRChatActions(db).map((action) => pullRequestKey(action)))]
  }
}
