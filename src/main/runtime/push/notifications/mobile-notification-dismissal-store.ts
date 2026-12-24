import { join } from 'node:path'
import { KeyedJsonRowCache } from '../../../sqlite/row-cache/keyed-json-row-cache'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import type { DeliveredNotificationIdentity } from '../../../../shared/notifications/mobile-notification-identity'
import {
  REDACTED_MOBILE_PUSH_NOTIFICATION_ID_PREFIX,
  redactedMobilePushNotificationId
} from '../mobile-push-delivery-policy'
import {
  applyDismissalEvent,
  collectDismissalEntryDiff,
  collectDeliveryDiff,
  dismissalEntryKey,
  dismissalRows,
  hasDistinctDeliveryKeys,
  isLiveDismissalEntry,
  readDismissalEntries,
  readDismissalEntry,
  retainDismissalEntries,
  toDeliveredNotificationRecord,
  type DeliveredNotificationRecord,
  type DismissalEvent,
  type DismissalRecordEntry
} from './mobile-notification-dismissal-entries'
import { MobileNotificationQuestionIndex } from './mobile-notification-question-index'

export type { DeliveredNotificationRecord } from './mobile-notification-dismissal-entries'

const DATABASE_FILE = 'mobile-notification-dismissals.db'
// Earlier builds rewrote this whole file per alert; it is imported once, then removed.
const LEGACY_FILE = 'mobile-notification-dismissals.json'
const RETRY_BACKOFF = { minMs: 100, maxMs: 60_000 }

type PendingEvent = DismissalEvent & { notificationId: string; at: number }

/**
 * One SQLite row per delivery, so each alert or dismissal saves only the rows it changed.
 * Until stored history is read it is never replaced: events queue and merge into it once a
 * retry reads it, and meanwhile any delivery may still be live.
 */
export class MobileNotificationDismissalStore {
  private entries: DismissalRecordEntry[] = []
  private readonly questionIndex = new MobileNotificationQuestionIndex()
  private hasDistinctKeys: boolean | undefined
  private historyKnown = false
  private pending: PendingEvent[] = []
  private dirty = false
  private dirtyKeys: Set<string> | 'full' | null = null
  private reinsertedKeys = new Set<string>()
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryDelayMs = 0
  private closed = false
  // Notification ids need no secure writer; its synchronous Windows icacls froze windows per alert (STA-9692).
  private readonly cache: KeyedJsonRowCache

  constructor(
    userDataPath: string,
    private readonly onRecovered?: () => void
  ) {
    this.cache = new KeyedJsonRowCache(join(userDataPath, DATABASE_FILE), {
      schemaVersion: 1,
      legacyPath: join(userDataPath, LEGACY_FILE)
    })
    const unread = this.hydrate()
    if (unread) {
      // Show what an older build's file says while the stored history stays unread.
      this.setEntries(unread.legacy ?? [])
      this.scheduleRetry()
    }
  }

  get isSaved(): boolean {
    return this.historyKnown && !this.dirty
  }

  record(event: DismissalEvent): void {
    const { notificationId } = event
    if (!notificationId) {
      return
    }
    const now = Date.now()
    const previous = this.entries
    const next = applyDismissalEvent(previous, { ...event, notificationId }, now)
    this.entries = next
    this.questionIndex.onRecord(event, notificationId, previous, next)
    if (event.type === 'notification' && next.at(-1)?.notificationId !== notificationId) {
      return
    }
    if (!this.historyKnown) {
      this.pending.push({ ...event, notificationId, at: now })
      this.pending = retainDismissalEntries(this.pending)
      if (this.closed) {
        // No retry timer runs after close: one bounded attempt, keeping the event on failure.
        this.attempt()
      }
      return
    }
    this.hasDistinctKeys ??=
      event.type === 'notification' ? hasDistinctDeliveryKeys(previous) : undefined
    this.hasDistinctKeys &&=
      !notificationId.includes('\u0000') && !event.notificationEpoch.includes('\u0000')
    const delivery =
      event.type === 'notification' && this.hasDistinctKeys && !this.dirty ? next.at(-1) : undefined
    const diff = delivery
      ? collectDeliveryDiff(previous, next, delivery)
      : collectDismissalEntryDiff(previous, next)
    if (this.dirtyKeys !== 'full') {
      this.dirtyKeys ??= new Set()
      for (const key of diff.dirtyKeys) {
        this.dirtyKeys.add(key)
      }
      for (const key of diff.reinsertedKeys) {
        this.reinsertedKeys.add(key)
      }
    }
    this.dirty = true
    if (!this.persist(delivery ? [delivery] : this.entries) && !this.closed) {
      this.scheduleRetry()
    } else if (this.retryTimer) {
      this.attempt()
    }
  }

  /** One bounded attempt to read unread history and save what is pending. */
  flush(): Promise<void> {
    this.attempt()
    return Promise.resolve()
  }

  /** Saves what it can and releases the database; later records still save per write. */
  close(): Promise<void> {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.attempt()
    this.closed = true
    this.cache.close()
    return Promise.resolve()
  }

  /** Unread history cannot rule a delivery out. */
  hasLiveDelivery(notificationId: string, original?: DeliveredNotificationIdentity): boolean {
    const now = Date.now()
    return (
      (!this.historyKnown && original === undefined) ||
      this.entries.some(
        (entry) =>
          entry.notificationId === notificationId &&
          (!original ||
            (entry.notificationEpoch === original.notificationEpoch &&
              entry.notificationSeq === original.notificationSeq)) &&
          isLiveDismissalEntry(entry, now)
      )
    )
  }

  liveDeliveries(prefix?: string): DeliveredNotificationRecord[] {
    const now = Date.now()
    return this.entries
      .filter(
        (entry) =>
          (!prefix || entry.notificationId.startsWith(prefix)) && isLiveDismissalEntry(entry, now)
      )
      .map(toDeliveredNotificationRecord)
  }

  liveQuestionDeliveriesForSession(sessionId: string): readonly DeliveredNotificationRecord[] {
    return this.questionIndex.liveForSession(this.entries, sessionId)
  }

  liveQuestionDeliveriesBySession(
    sessionIds?: ReadonlySet<string>
  ): Map<string, DeliveredNotificationRecord[]> {
    return this.questionIndex.liveBySession(this.entries, sessionIds)
  }

  reconcile(delivered: readonly DeliveredNotificationIdentity[]): DeliveredNotificationIdentity[] {
    if (delivered.length === 0) {
      return []
    }
    const now = Date.now()
    const hasRedacted = delivered.some((item) =>
      item.notificationId.startsWith(REDACTED_MOBILE_PUSH_NOTIFICATION_ID_PREFIX)
    )
    const dismissedByKey = new Map<string, number>()
    const setMax = (epoch: string, id: string, seq: number): void => {
      const key = `${epoch}\u0000${id}`
      dismissedByKey.set(key, Math.max(dismissedByKey.get(key) ?? -1, seq))
    }
    for (const { notificationEpoch, notificationId, dismissedThrough, expiresAt } of this.entries) {
      if (dismissedThrough < 0 || expiresAt <= now) {
        continue
      }
      setMax(notificationEpoch, notificationId, dismissedThrough)
      if (hasRedacted) {
        setMax(
          notificationEpoch,
          redactedMobilePushNotificationId(notificationId),
          dismissedThrough
        )
      }
    }
    return delivered.filter((item) => {
      const through = dismissedByKey.get(`${item.notificationEpoch}\u0000${item.notificationId}`)
      return through !== undefined && through >= item.notificationSeq
    })
  }

  /** Returns why history stays unread, or undefined once it is read and merged. */
  private hydrate(): { legacy?: DismissalRecordEntry[] } | undefined {
    // A file still present came from an older build unless its receipt shows it was imported.
    const streamed: DismissalRecordEntry[] = []
    const loaded = this.cache.loadStreamed(readLegacyHistory, ({ json }) => {
      try {
        const entry = readDismissalEntry(JSON.parse(json))
        if (entry) {
          streamed.push(entry)
        }
      } catch {
        // Ignore malformed persisted rows just like parseKeyedJsonRows.
      }
    })
    if (loaded.kind === 'unavailable') {
      console.warn('[notifications] Could not read dismissal recovery state', loaded.error)
      return { legacy: loaded.legacy }
    }
    let entries: DismissalRecordEntry[]
    if (loaded.kind === 'import') {
      try {
        this.cache.write(dismissalRows(loaded.value), { importReceipt: loaded.receipt })
      } catch (error) {
        console.warn('[notifications] Could not read dismissal recovery state', error)
        return { legacy: loaded.value }
      }
      entries = loaded.value
    } else {
      entries = loaded.rebuilt ? [] : retainDismissalEntries(streamed)
    }
    for (const event of this.pending) {
      entries = applyDismissalEvent(entries, event, event.at)
    }
    this.dirty = this.pending.length > 0
    this.dirtyKeys = this.dirty ? 'full' : null
    this.reinsertedKeys.clear()
    this.pending.length = 0
    this.setEntries(entries)
    this.historyKnown = true
    return undefined
  }

  private setEntries(entries: DismissalRecordEntry[]): void {
    this.entries = entries
    this.questionIndex.reset(entries)
  }

  private persist(changedEntries: readonly DismissalRecordEntry[] = this.entries): boolean {
    if (!this.dirty || !this.historyKnown) {
      return true
    }
    try {
      if (this.dirtyKeys && this.dirtyKeys !== 'full') {
        if (this.dirtyKeys.size > 0) {
          const changes = new Map<string, string | null>()
          for (const key of this.dirtyKeys) {
            changes.set(key, null)
          }
          for (const entry of changedEntries) {
            const key = dismissalEntryKey(entry)
            if (this.dirtyKeys.has(key)) {
              // Preserve `this.entries` tail order when assigning `seq` for reinserted keys.
              changes.delete(key)
              changes.set(key, JSON.stringify(entry))
            }
          }
          this.cache.patch(changes, () => dismissalRows(this.entries), {
            reinsertKeys: this.reinsertedKeys.size > 0 ? this.reinsertedKeys : undefined
          })
        }
      } else {
        this.cache.write(dismissalRows(this.entries))
      }
      this.dirty = false
      this.dirtyKeys = null
      this.reinsertedKeys.clear()
      this.retryDelayMs = 0
      return true
    } catch (error) {
      console.warn('[notifications] Could not persist dismissal recovery state', error)
      return false
    }
  }

  private attempt(): boolean {
    const recovering = !this.isSaved || this.retryTimer !== undefined
    if (!this.historyKnown && this.hydrate()) {
      return false
    }
    const saved = this.persist()
    if (saved && recovering) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
      this.onRecovered?.()
    }
    return saved
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.closed) {
      return
    }
    this.retryDelayMs = nextRetryDelayMs(this.retryDelayMs, RETRY_BACKOFF)
    const delay = this.retryDelayMs
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (!this.attempt()) {
        this.scheduleRetry()
      }
    }, delay)
    const timer: unknown = this.retryTimer
    if (
      typeof timer === 'object' &&
      timer !== null &&
      'unref' in timer &&
      typeof timer.unref === 'function'
    ) {
      timer.unref()
    }
  }
}

/** History an older build wrote; corrupt bytes are rejected and never replace stored rows. */
function readLegacyHistory(text: string): DismissalRecordEntry[] | null {
  const value: unknown = JSON.parse(text)
  return Array.isArray(value) ? readDismissalEntries(value) : null
}
