import {
  deletePRReviewDeliveries,
  hasPRReviewDelivery,
  markPRReviewDelivered,
  readOldestPRReviewDelivery,
  readPRReviewDeliveryChatIds,
  readPRReviewOwners,
  readPRReviewWatchChatIds,
  recordPRReviewObservations
} from './pr-review-deliveries'
import type Database from '../../sqlite/sync-database'
import {
  readDuePRPendingActions,
  nextPRPendingActionAt,
  deferPRPendingAction,
  type PRPendingActionRow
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
import { pullRequestKey } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { PRVerifiedAction } from './pr-pending-action-types'

export type PRWatchRead =
  | { kind: 'due'; now: number; limit: number; running: string[] }
  | { kind: 'next'; after: number }
  | { kind: 'heads'; prKey: string }
  | { kind: 'oldest-delivery'; chatId: string }
  | { kind: 'has-delivery'; chatId: string }
  | { kind: 'owed-chats' }
  | { kind: 'watch-chats' }
  | { kind: 'review-owners'; prKey: string; since: number }

export type PRWatchReadValues = {
  due: PRPendingActionRow[]
  next: number | null
  heads: ReturnType<typeof readPRPendingHeads>
  'oldest-delivery':
    | ReturnType<typeof readOldestPRPendingDelivery>
    | ReturnType<typeof readOldestPRReviewDelivery>
  'has-delivery': boolean
  'owed-chats': string[]
  'watch-chats': string[]
  'review-owners': string[]
}

export type PRWatchEffect =
  | { kind: 'active'; now: number; windowMs: number }
  | { kind: 'retire'; now: number; windowMs: number; held: string[] }
  | { kind: 'settle'; row: PRPendingActionRow; indices: number[]; verified: PRVerifiedAction[] }
  | { kind: 'head'; read: Parameters<typeof recordPRHeadObservation>[1] }
  | { kind: 'defer'; row: PRPendingActionRow; nextAt: number }
  | { kind: 'delivered'; chatId: string; eventId: number; itemId: string; reviewPost?: true }
  | {
      kind: 'review-posts'
      prKey: string
      chatIds: string[]
      posts: Parameters<typeof recordPRReviewObservations>[2]
    }
  | { kind: 'end'; prKey: string }
  | { kind: 'delete-moved'; prKey: string }
  | { kind: 'delete-head'; prKey: string; headSha: string }
  | { kind: 'delete-chats'; chatIds: string[] }

export type PRWatchEffectValues = {
  active: ReturnType<typeof activeSavedPRWatches>
  retire: void
  settle: void
  head: ReturnType<typeof recordPRHeadObservation>
  defer: void
  delivered: void
  'review-posts': string[]
  end: void
  'delete-moved': void
  'delete-head': void
  'delete-chats': string[]
}

/** The host can name watch operations; SQL and transaction ownership stay on their workers. */
export type PRWatchStorage = {
  readonly readOnly: boolean
  readonly isClosed: boolean
  read<O extends PRWatchRead>(operation: O): Promise<PRWatchReadValues[O['kind']]>
  write<O extends PRWatchEffect>(operation: O): Promise<PRWatchEffectValues[O['kind']]>
}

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
    case 'oldest-delivery': {
      const check = readOldestPRPendingDelivery(db, operation.chatId)
      return check ?? readOldestPRReviewDelivery(db, operation.chatId)
    }
    case 'has-delivery':
      return hasPRPendingDelivery(db, operation.chatId) || hasPRReviewDelivery(db, operation.chatId)
    case 'owed-chats':
      return [...new Set([...readPRPendingDeliveryChatIds(db), ...readPRReviewDeliveryChatIds(db)])]
    case 'watch-chats':
      return [...new Set([...readPRWatchChatIds(db), ...readPRReviewWatchChatIds(db)])]
    case 'review-owners':
      return readPRReviewOwners(db, operation.prKey, operation.since)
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
    case 'review-posts':
      return recordPRReviewObservations(db, operation.prKey, operation.posts, operation.chatIds)
    case 'delivered':
      return (operation.reviewPost ? markPRReviewDelivered : markPRDeliveryDelivered)(
        db,
        operation.chatId,
        operation.eventId,
        operation.itemId
      )
    case 'end':
      return endPRWatchState(db, operation.prKey)
    case 'delete-moved':
      return deletePRMovedHeads(db, operation.prKey)
    case 'delete-head':
      return deletePRPendingHead(db, operation.prKey, operation.headSha)
    case 'delete-chats':
      deletePRReviewDeliveries(db, operation.chatIds)
      deletePRWatchChats(db, operation.chatIds)
      return [...new Set(readPRChatActions(db).map((action) => pullRequestKey(action)))]
  }
}
