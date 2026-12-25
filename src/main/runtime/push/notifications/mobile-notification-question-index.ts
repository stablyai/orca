import {
  isLiveDismissalEntry,
  toDeliveredNotificationRecord,
  type DeliveredNotificationRecord,
  type DismissalEvent,
  type DismissalRecordEntry
} from './mobile-notification-dismissal-entries'
import { questionDeliverySession } from './structured-attention-reconcile'

const EMPTY_DELIVERIES: readonly DeliveredNotificationRecord[] = Object.freeze([])

/** Lazily built per-session index of undismissed local question deliveries. */
export class MobileNotificationQuestionIndex {
  private bySession: Map<string, DismissalRecordEntry[]> | null = new Map()

  reset(entries: readonly DismissalRecordEntry[]): void {
    this.bySession = entries.length === 0 ? new Map() : null
  }

  onRecord(
    event: DismissalEvent,
    notificationId: string,
    previous: readonly DismissalRecordEntry[],
    next: readonly DismissalRecordEntry[]
  ): void {
    const index = this.bySession
    if (index === null) {
      return
    }
    const tail = event.type === 'notification' ? next.at(-1) : undefined
    const added =
      tail &&
      tail.notificationId === notificationId &&
      tail.notificationEpoch === event.notificationEpoch &&
      tail.notificationSeq === event.notificationSeq
        ? tail
        : undefined
    const addedSession =
      added && added.dismissedThrough < added.notificationSeq
        ? questionDeliverySession(added)
        : undefined
    if (event.type === 'notification' && next.length === previous.length + 1) {
      if (addedSession !== undefined) {
        const bucket = index.get(addedSession)
        if (bucket) {
          bucket.push(added!)
        } else {
          index.set(addedSession, [added!])
        }
      }
      return
    }
    if (index.size === 0) {
      if (addedSession !== undefined) {
        index.set(addedSession, [added!])
      }
      return
    }
    this.bySession = null
  }

  liveForSession(
    entries: readonly DismissalRecordEntry[],
    sessionId: string
  ): readonly DeliveredNotificationRecord[] {
    const bucket = this.ensure(entries).get(sessionId)
    if (!bucket) {
      return EMPTY_DELIVERIES
    }
    const now = Date.now()
    let live: DeliveredNotificationRecord[] | undefined
    for (const entry of bucket) {
      if (isLiveDismissalEntry(entry, now)) {
        live ??= []
        live.push(toDeliveredNotificationRecord(entry))
      }
    }
    return live ?? EMPTY_DELIVERIES
  }

  liveBySession(
    entries: readonly DismissalRecordEntry[],
    sessionIds?: ReadonlySet<string>
  ): Map<string, DeliveredNotificationRecord[]> {
    const index = this.ensure(entries)
    const sessions = new Map<string, DeliveredNotificationRecord[]>()
    if (index.size === 0 || (sessionIds && sessionIds.size === 0)) {
      return sessions
    }
    const now = Date.now()
    const visit = (sessionId: string, bucket: readonly DismissalRecordEntry[]): void => {
      let live: DeliveredNotificationRecord[] | undefined
      for (const entry of bucket) {
        if (isLiveDismissalEntry(entry, now)) {
          live ??= []
          live.push(toDeliveredNotificationRecord(entry))
        }
      }
      if (live) {
        sessions.set(sessionId, live)
      }
    }
    if (sessionIds) {
      for (const sessionId of sessionIds) {
        const bucket = index.get(sessionId)
        if (bucket) {
          visit(sessionId, bucket)
        }
      }
    } else {
      for (const [sessionId, bucket] of index) {
        visit(sessionId, bucket)
      }
    }
    return sessions
  }

  private ensure(entries: readonly DismissalRecordEntry[]): Map<string, DismissalRecordEntry[]> {
    if (this.bySession !== null) {
      return this.bySession
    }
    const index = new Map<string, DismissalRecordEntry[]>()
    for (const entry of entries) {
      if (entry.dismissedThrough >= entry.notificationSeq) {
        continue
      }
      const sessionId = questionDeliverySession(entry)
      if (sessionId === undefined) {
        continue
      }
      const bucket = index.get(sessionId)
      if (bucket) {
        bucket.push(entry)
      } else {
        index.set(sessionId, [entry])
      }
    }
    this.bySession = index
    return index
  }
}
