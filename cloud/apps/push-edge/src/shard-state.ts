import { createHash } from 'node:crypto'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'

// Hosts repeat a send once, seconds later, and no alert outlives 5 minutes. So events are needed only
// for the 15-minute quota, and a dismissal only as long as an alert it overtook.
export const DISMISSAL_RETENTION_MS = 10 * 60_000

// Kept small: a busy shard holds tens of thousands.
export type EventRecord = {
  key: string
  host: string
  kind: 'alert' | 'dismiss'
  print: string
  at: number
  expiresAt: number
  // Pairs: a registration, then its receipt id, or '' when none was asked for.
  recipients: string[]
}

export type QueuedAlert = {
  id: string
  host: string
  registrationId: string
  notification: PushNotification
  receipt?: string
  at: number
  // Breaks ties between alerts accepted in the same millisecond.
  order: number
  dueAt: number
  expiresAt: number
  attempts: number
}

export type Dismissal = { key: string; seq: number; at: number }
export type Receipt = {
  id: string
  registrationId: string
  recipient: string
  silent: boolean
  expiresAt: number
}

// Every change to a shard's memory is one of these. They are what a commit saves and a restart replays.
export type ShardChange =
  | { t: 'event'; event: EventRecord }
  | { t: 'recipient'; key: string; registrationId: string; receiptId: string }
  | { t: 'queue'; alert: QueuedAlert }
  | { t: 'done'; id: string; receipt?: Receipt }
  | { t: 'retry'; id: string; dueAt: number; attempts: number }
  | { t: 'dismissal'; dismissal: Dismissal }

export type ShardSnapshot = {
  events: EventRecord[]
  queue: QueuedAlert[]
  dismissals: Dismissal[]
  receipts: Receipt[]
}

export const shortHash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 16)
export const dismissalKey = (host: string, epoch: string, id: string): string =>
  shortHash([host, epoch, id])
const quotaKey = (host: string, kind: string): string => `${host}\0${kind}`

export class ShardState {
  readonly events = new Map<string, EventRecord>()
  readonly queue = new Map<string, QueuedAlert>()
  private readonly byPhone = new Map<string, Map<string, QueuedAlert>>()
  private readonly dismissals = new Map<string, Dismissal>()
  private readonly receipts = new Map<string, Receipt>()
  // Creation times of a host's events, oldest first.
  private readonly quota = new Map<string, number[]>()

  apply(change: ShardChange): void {
    switch (change.t) {
      case 'event': {
        const { event } = change
        this.events.set(event.key, event)
        const times = this.quota.get(quotaKey(event.host, event.kind))
        if (times) {
          times.push(event.at)
        } else {
          this.quota.set(quotaKey(event.host, event.kind), [event.at])
        }
        return
      }
      case 'recipient': {
        this.events.get(change.key)?.recipients.push(change.registrationId, change.receiptId)
        return
      }
      case 'queue': {
        const { alert } = change
        this.queue.set(alert.id, alert)
        const phone = this.byPhone.get(alert.registrationId)
        if (phone) {
          phone.set(alert.id, alert)
        } else {
          this.byPhone.set(alert.registrationId, new Map([[alert.id, alert]]))
        }
        return
      }
      case 'done': {
        const alert = this.queue.get(change.id)
        this.queue.delete(change.id)
        const phone = alert && this.byPhone.get(alert.registrationId)
        phone?.delete(change.id)
        if (alert && phone?.size === 0) {
          this.byPhone.delete(alert.registrationId)
        }
        if (change.receipt) {
          this.receipts.set(change.receipt.id, change.receipt)
        }
        return
      }
      case 'retry': {
        const alert = this.queue.get(change.id)
        if (alert) {
          alert.dueAt = change.dueAt
          alert.attempts = change.attempts
        }
        return
      }
      case 'dismissal': {
        const { dismissal } = change
        const seq = Math.max(dismissal.seq, this.dismissals.get(dismissal.key)?.seq ?? 0)
        this.dismissals.set(dismissal.key, { ...dismissal, seq })
      }
    }
  }

  recentEvents(host: string, kind: string, now: number): number {
    const key = quotaKey(host, kind)
    const times = this.quota.get(key)
    if (!times) {
      return 0
    }
    const expired = times.findIndex((at) => at > now - PUSH_LIMITS.eventQuotaWindowMs)
    if (expired !== 0) {
      times.splice(0, expired === -1 ? times.length : expired)
    }
    if (times.length === 0) {
      this.quota.delete(key)
    }
    return times.length
  }

  isDismissed(host: string, notification: PushNotification): boolean {
    if (notification.kind === 'dismiss' || !notification.notificationId) {
      return false
    }
    const key = dismissalKey(host, notification.notificationEpoch, notification.notificationId)
    return (this.dismissals.get(key)?.seq ?? -1) >= notification.notificationSeq
  }

  queuedFor(registrationId: string): Iterable<QueuedAlert> {
    return this.byPhone.get(registrationId)?.values() ?? []
  }

  phonesWaiting(): Iterable<string> {
    return this.byPhone.keys()
  }

  // The alert this phone gets next: earliest due, then in the order accepted.
  nextFor(registrationId: string): QueuedAlert | undefined {
    let next: QueuedAlert | undefined
    for (const alert of this.queuedFor(registrationId)) {
      if (
        !next ||
        alert.dueAt < next.dueAt ||
        (alert.dueAt === next.dueAt && alert.order < next.order)
      ) {
        next = alert
      }
    }
    return next
  }

  receipt(id: string, now: number): Receipt | undefined {
    const receipt = this.receipts.get(id)
    return receipt && receipt.expiresAt > now ? receipt : undefined
  }

  // Runs right before a snapshot, which then no longer has what it dropped.
  forgetOld(now: number): void {
    for (const event of this.events.values()) {
      if (event.at <= now - PUSH_LIMITS.eventQuotaWindowMs) {
        this.events.delete(event.key)
        this.recentEvents(event.host, event.kind, now)
      }
    }
    for (const [key, dismissal] of this.dismissals) {
      if (dismissal.at <= now - DISMISSAL_RETENTION_MS) {
        this.dismissals.delete(key)
      }
    }
    for (const receipt of this.receipts.values()) {
      if (receipt.expiresAt <= now) {
        this.receipts.delete(receipt.id)
      }
    }
  }

  snapshot(): ShardSnapshot {
    return {
      events: [...this.events.values()],
      queue: [...this.queue.values()],
      dismissals: [...this.dismissals.values()],
      receipts: [...this.receipts.values()]
    }
  }

  restore(snapshot: ShardSnapshot): void {
    for (const event of snapshot.events) {
      this.apply({ t: 'event', event })
    }
    for (const alert of snapshot.queue) {
      this.apply({ t: 'queue', alert })
    }
    for (const dismissal of snapshot.dismissals) {
      this.apply({ t: 'dismissal', dismissal })
    }
    for (const receipt of snapshot.receipts) {
      this.receipts.set(receipt.id, receipt)
    }
  }
}
