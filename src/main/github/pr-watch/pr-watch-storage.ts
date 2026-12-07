import type { JournalSqlDatabase } from '../../native-chat/agent-session-journal/database/journal-sql-database'
import type { PRPendingActionRow } from './pr-pending-actions'
import type { recordPRHeadObservation, activeSavedPRWatches } from './pr-head-evaluation'
import type { readPRPendingHeads, readOldestPRPendingDelivery } from './pr-check-event-tables'
import type { readOldestPRPendingReviewDelivery, recordPRReviews } from './pr-review-event-tables'
import type { PRVerifiedAction } from './pr-pending-action-types'

export type PRWatchRead =
  | { kind: 'due'; now: number; limit: number; running: string[] }
  | { kind: 'next'; after: number }
  | { kind: 'heads'; prKey: string }
  | { kind: 'oldest-delivery'; chatId: string }
  | { kind: 'oldest-review-delivery'; chatId: string }
  | { kind: 'has-delivery'; chatId: string }
  | { kind: 'owed-chats' }
  | { kind: 'watch-chats' }

export type PRWatchReadValues = {
  due: PRPendingActionRow[]
  next: number | null
  heads: ReturnType<typeof readPRPendingHeads>
  'oldest-delivery': ReturnType<typeof readOldestPRPendingDelivery>
  'oldest-review-delivery': ReturnType<typeof readOldestPRPendingReviewDelivery>
  'has-delivery': boolean
  'owed-chats': string[]
  'watch-chats': string[]
}

export type PRWatchEffect =
  | { kind: 'active'; now: number; windowMs: number }
  | { kind: 'retire'; now: number; windowMs: number; held: string[] }
  | { kind: 'settle'; row: PRPendingActionRow; indices: number[]; verified: PRVerifiedAction[] }
  | { kind: 'head'; read: Parameters<typeof recordPRHeadObservation>[1] }
  | { kind: 'defer'; row: PRPendingActionRow; nextAt: number }
  | { kind: 'delivered'; chatId: string; eventId: number; itemId: string }
  | { kind: 'reviews'; read: Parameters<typeof recordPRReviews>[1] }
  | { kind: 'review-delivered'; chatId: string; eventId: number; itemId: string }
  | { kind: 'end'; prKey: string }
  | { kind: 'delete-moved'; prKey: string }
  | { kind: 'delete-head'; prKey: string; headSha: string }
  | { kind: 'delete-chats'; chatIds: string[] }

export type PRWatchEffectValues = {
  active: ReturnType<typeof activeSavedPRWatches>
  retire: void
  settle: string[]
  head: ReturnType<typeof recordPRHeadObservation>
  defer: void
  delivered: void
  reviews: string[]
  'review-delivered': void
  end: void
  'delete-moved': void
  'delete-head': void
  'delete-chats': string[]
}

/** The host can name watch operations; SQL and transaction ownership stay on their workers
 *  (`pr-watch-storage-sql.ts`, imported only by the journal SQL workers). */
export type PRWatchStorage = {
  readonly readOnly: boolean
  readonly isClosed: boolean
  read<O extends PRWatchRead>(operation: O): Promise<PRWatchReadValues[O['kind']]>
  write<O extends PRWatchEffect>(operation: O): Promise<PRWatchEffectValues[O['kind']]>
}

export function prWatchStorage(database: JournalSqlDatabase): PRWatchStorage {
  return {
    get readOnly() {
      return database.readOnly
    },
    get isClosed() {
      return database.isClosed
    },
    async read<O extends PRWatchRead>(operation: O): Promise<PRWatchReadValues[O['kind']]> {
      const result = await database.readers.database({ kind: 'pr-watch', operation })
      if (result.kind !== 'pr-watch') {
        throw new Error('missing PR-watch read result')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker evaluates exactly this named operation.
      return result.value as PRWatchReadValues[O['kind']]
    },
    async write<O extends PRWatchEffect>(operation: O): Promise<PRWatchEffectValues[O['kind']]> {
      const [result] = await database.effects([{ kind: 'pr-watch', operation }])
      if (!result || typeof result !== 'object' || !('prWatch' in result)) {
        throw new Error('missing PR-watch effect acknowledgement')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the acknowledged effect evaluates exactly this named operation.
      return result.prWatch as PRWatchEffectValues[O['kind']]
    }
  }
}
