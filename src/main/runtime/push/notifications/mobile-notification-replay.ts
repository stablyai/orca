import { randomUUID } from 'node:crypto'
import { isAgentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import type { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'
import type { StructuredQuestionRecovery } from './structured-question-recovery'
import type { MobileNotificationEvent } from '#shared/notifications/mobile-notification-events'

// Buffer missed mobile notifications; notificationSeq must match live fan-out for client watermarks/dedup.
export type ReplayableMobileNotification = MobileNotificationEvent & {
  notificationSeq: number
  // Identify the counter lifetime so persisted watermarks survive desktop restarts.
  notificationEpoch: string
}

// Match the client 256-notification cap; longer gaps resume cold from retained/live events.
const DEFAULT_CAPACITY = 256

export class MobileNotificationReplayBuffer {
  private readonly capacity: number
  private seq = 0
  private heldFrom?: number
  private readonly buffer: ReplayableMobileNotification[] = []
  // Persisted client watermarks can exceed a restarted counter; an epoch invalidates that stale position.
  private readonly epochId: string = randomUUID()

  constructor(capacity: number = DEFAULT_CAPACITY) {
    this.capacity = capacity
  }

  get epoch(): string {
    return this.epochId
  }

  record(
    event: MobileNotificationEvent,
    beforeRecord?: (seq: number) => boolean
  ): number | undefined {
    const seq = this.seq + 1
    if (beforeRecord && !beforeRecord(seq)) {
      return undefined
    }
    this.seq = seq
    this.buffer.push({ ...event, notificationSeq: seq, notificationEpoch: this.epochId })
    if (this.heldFrom === undefined) {
      this.trimHistory()
    }
    return seq
  }

  private trimHistory(): void {
    if (this.buffer.length > this.capacity) {
      this.buffer.splice(0, this.buffer.length - this.capacity)
    }
  }

  // Reserve identities synchronously for reads, but keep both reconnect and live streams
  // behind the same watermark until main answers the presence request.
  holdFrom(seq: number): void {
    this.heldFrom = seq
  }

  dismissWhileHeld(dismiss: Extract<MobileNotificationEvent, { type: 'dismiss' }>): boolean {
    const target = dismiss.dismissedDelivery
    let remaining = false
    for (let i = this.buffer.length - 1; i >= 0; i--) {
      const entry = this.buffer[i]!
      if (this.heldFrom === undefined || entry.notificationSeq < this.heldFrom) {
        break
      }
      if (entry.type === 'notification') {
        if (
          entry.notificationId === dismiss.notificationId &&
          (!target ||
            (target.notificationEpoch === entry.notificationEpoch &&
              target.notificationSeq >= entry.notificationSeq))
        ) {
          this.buffer.splice(i, 1)
        } else {
          remaining = true
        }
      }
    }
    return remaining
  }

  releaseHeld(away: boolean | undefined): ReplayableMobileNotification[] {
    const start = this.buffer.findIndex(
      (entry) => this.heldFrom !== undefined && entry.notificationSeq >= this.heldFrom
    )
    this.heldFrom = undefined
    if (start === -1) {
      return []
    }
    const released: ReplayableMobileNotification[] = []
    let retained = start
    for (let i = start; i < this.buffer.length; i++) {
      const entry = this.buffer[i]!
      // Dismissals already went live. Keep them for reconnect even if presence expired.
      if (entry.type === 'notification') {
        if (away === undefined) {
          continue
        }
        entry.desktopAway = away
        released.push(entry)
      }
      this.buffer[retained++] = entry
    }
    this.buffer.length = retained
    this.trimHistory()
    return released
  }

  // Return retained events above the watermark; a different epoch invalidates it and returns the whole buffer.
  // Missing epochs preserve the seq-only cut for older clients; eviction can shorten repeated results.
  getMissedSince(lastSeenSeq: number, epoch?: string): ReplayableMobileNotification[] {
    if (epoch !== undefined && epoch !== this.epochId) {
      lastSeenSeq = 0
    }
    if (lastSeenSeq >= this.seq) {
      return []
    }
    return this.buffer.filter(
      (entry) =>
        entry.notificationSeq > lastSeenSeq &&
        (this.heldFrom === undefined || entry.notificationSeq < this.heldFrom)
    )
  }

  get size(): number {
    return this.buffer.length
  }
}

export function recordMobileNotificationDelivery(
  replay: MobileNotificationReplayBuffer,
  store: MobileNotificationDismissalStore | null,
  event: MobileNotificationEvent,
  questions: StructuredQuestionRecovery,
  cooldowns: Map<string, number>,
  retry?: Parameters<StructuredQuestionRecovery['defer']>[1]
): ReplayableMobileNotification | undefined {
  const persist = (seq: number): boolean => {
    try {
      const delivery = { ...event, notificationSeq: seq, notificationEpoch: replay.epoch }
      store?.record(delivery)
      return (
        store?.isSaved === true &&
        (!question ||
          store.hasLiveDelivery(event.notificationId!, {
            ...delivery,
            notificationId: event.notificationId!
          }))
      )
    } catch {
      console.warn('[notifications] Could not persist dismissal recovery state')
      return false
    }
  }
  const question =
    event.type === 'notification' && isAgentSessionQuestionAttentionKey(event.notificationId)
  const seq = replay.record(event, question ? persist : undefined)
  if (
    seq === undefined &&
    event.type === 'notification' &&
    event.legacySocketAllowed &&
    event.emittedAt !== undefined
  ) {
    const { executionHost, attentionKey, worktreeId } = event
    cooldowns.delete(JSON.stringify([executionHost, attentionKey ?? worktreeId ?? 'global']))
  }
  if (seq !== undefined && !question) {
    persist(seq)
  }
  if (event.notificationId && (seq !== undefined || retry)) {
    questions.defer(event.notificationId, seq === undefined ? retry : undefined)
  }
  return seq === undefined
    ? undefined
    : { ...event, notificationSeq: seq, notificationEpoch: replay.epoch }
}
