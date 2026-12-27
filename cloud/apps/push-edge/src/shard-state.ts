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
  // Loaded from storage, which has neither its text nor its IDs, only these two hashes of them.
  general?: true
  collapseId: string
  dismissal?: string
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
// Roughly the characters each entry takes in a snapshot. Memory holds about twice that.
const EVENT_WEIGHT = 170
const RECEIPT_WEIGHT = 250
const DISMISSAL_WEIGHT = 80
const recipientWeight = (id: string, receiptId: string): number => id.length + receiptId.length + 6
export function eventWeight({ recipients }: EventRecord): number {
  let weight = EVENT_WEIGHT
  for (let index = 0; index < recipients.length; index += 2) {
    weight += recipientWeight(recipients[index]!, recipients[index + 1]!)
  }
  return weight
}
export function alertWeight({ notification }: QueuedAlert): number {
  let weight = 500
  for (const value of Object.values(notification)) {
    weight += typeof value === 'string' ? value.length : 0
  }
  return weight
}

const quotaKey = (host: string, kind: string): string => `${host}\0${kind}`

export class ShardState {
  readonly events = new Map<string, EventRecord>()
  readonly queue = new Map<string, QueuedAlert>()
  private readonly byPhone = new Map<string, Map<string, QueuedAlert>>()
  private readonly dismissals = new Map<string, Dismissal>()
  private readonly receipts = new Map<string, Receipt>()
  // Creation times of a host's events, oldest first.
  private readonly quota = new Map<string, number[]>()
  private readonly queuedByHost = new Map<string, number>()
  weight = 0

  apply(change: ShardChange): void {
    switch (change.t) {
      case 'event': {
        const { event } = change
        const replaced = this.events.get(event.key)
        this.weight += eventWeight(event) - (replaced ? eventWeight(replaced) : 0)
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
        const event = this.events.get(change.key)
        if (event) {
          event.recipients.push(change.registrationId, change.receiptId)
          this.weight += recipientWeight(change.registrationId, change.receiptId)
        }
        return
      }
      case 'queue': {
        const { alert } = change
        this.queue.set(alert.id, alert)
        this.weight += alertWeight(alert)
        this.queuedByHost.set(alert.host, this.queuedFrom(alert.host) + 1)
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
        if (alert) {
          this.unqueue(alert)
        }
        if (change.receipt) {
          this.keepReceipt(change.receipt)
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
        const known = this.dismissals.get(dismissal.key)
        this.weight += known ? 0 : DISMISSAL_WEIGHT
        const seq = Math.max(dismissal.seq, known?.seq ?? 0)
        this.dismissals.set(dismissal.key, { ...dismissal, seq })
      }
    }
  }

  queuedFrom(host: string): number {
    return this.queuedByHost.get(host) ?? 0
  }

  private unqueue(alert: QueuedAlert): void {
    this.queue.delete(alert.id)
    this.weight -= alertWeight(alert)
    const phone = this.byPhone.get(alert.registrationId)
    phone?.delete(alert.id)
    if (phone?.size === 0) {
      this.byPhone.delete(alert.registrationId)
    }
    const left = this.queuedFrom(alert.host) - 1
    if (left > 0) {
      this.queuedByHost.set(alert.host, left)
    } else {
      this.queuedByHost.delete(alert.host)
    }
  }

  private keepReceipt(receipt: Receipt): void {
    this.weight += this.receipts.has(receipt.id) ? 0 : RECEIPT_WEIGHT
    this.receipts.set(receipt.id, receipt)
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

  isDismissed({
    dismissal,
    notification
  }: Pick<QueuedAlert, 'dismissal' | 'notification'>): boolean {
    if (notification.kind === 'dismiss' || !dismissal) {
      return false
    }
    return (this.dismissals.get(dismissal)?.seq ?? -1) >= notification.notificationSeq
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

  // Goes by time alone, so a restart that loads an entry dropped here drops it again.
  forgetOld(now: number): void {
    for (const event of this.events.values()) {
      if (event.at <= now - PUSH_LIMITS.eventQuotaWindowMs) {
        this.events.delete(event.key)
        this.weight -= eventWeight(event)
        this.recentEvents(event.host, event.kind, now)
      }
    }
    for (const [key, dismissal] of this.dismissals) {
      if (dismissal.at <= now - DISMISSAL_RETENTION_MS) {
        this.dismissals.delete(key)
        this.weight -= DISMISSAL_WEIGHT
      }
    }
    for (const receipt of this.receipts.values()) {
      if (receipt.expiresAt <= now) {
        this.receipts.delete(receipt.id)
        this.weight -= RECEIPT_WEIGHT
      }
    }
  }

  // In parts of about `maxWeight`, so that a large state is never one text. Each part is of the state
  // as it is when asked for.
  *snapshot(maxWeight = Infinity): Generator<ShardSnapshot> {
    let part: ShardSnapshot = { events: [], queue: [], dismissals: [], receipts: [] }
    let weight = 0
    const isFull = (added: number): boolean => (weight += added) >= maxWeight
    const take = (): ShardSnapshot => {
      const full = part
      part = { events: [], queue: [], dismissals: [], receipts: [] }
      weight = 0
      return full
    }
    for (const event of this.events.values()) {
      part.events.push(event)
      if (isFull(eventWeight(event))) {
        yield take()
      }
    }
    for (const alert of this.queue.values()) {
      part.queue.push(alert)
      if (isFull(alertWeight(alert))) {
        yield take()
      }
    }
    for (const dismissal of this.dismissals.values()) {
      part.dismissals.push(dismissal)
      if (isFull(DISMISSAL_WEIGHT)) {
        yield take()
      }
    }
    for (const receipt of this.receipts.values()) {
      part.receipts.push(receipt)
      if (isFull(RECEIPT_WEIGHT)) {
        yield take()
      }
    }
    yield part
  }

  // Adds one part. The quota needs each host's events oldest first, which is their order in a snapshot.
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
      this.keepReceipt(receipt)
    }
  }
}
