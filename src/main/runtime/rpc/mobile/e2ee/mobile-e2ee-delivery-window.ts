const INITIAL_WINDOW_BYTES = 16 * 1024
const MIN_WINDOW_BYTES = 4 * 1024
const MAX_WINDOW_BYTES = 8 * 1024 * 1024
const MIN_PART_BYTES = 2 * 1024
// Small enough that a link that suddenly slows still finishes one within the phone's liveness checks.
const MAX_PART_BYTES = 32 * 1024
// Bytes kept queued past what the link holds: urgent frames wait about this long, and less would leave
// a lossy link idle while a lost packet is resent.
const TARGET_QUEUE_MS = 750
// A path's floor round trip can rise (e.g. a cell handover), so it is measured again this often.
const ROUND_TRIP_EPOCH_MS = 10_000
const MIN_EPOCH_RECEIPTS = 6
// Long enough that a full link rarely pays for another try, short enough that a wrong verdict passes.
const OWN_QUEUE_MEMORY_MS = 120_000
// Resending a lost packet delays receipts without the link being slower, so the best recent rate counts.
const RATE_SAMPLES = 8
// A phone's own upload can hold its receipts back for a minute, and its liveness checks need to hear something meanwhile.
const MIN_OVERDUE_MS = 2_000
const MAX_OVERDUE_MS = 5_000
// Far more than a full window needs; only a phone gone silent leaves this many unanswered.
const MAX_AWAITED_PARTS = 4096

type SentPart = {
  receipt: number
  sentAt: number
  sentBytes: number
  /** What had been delivered when this was sent, and when the last of that was sent. */
  deliveredBytes: number
  deliveredSentAt: number
}

/** A longer round trip on trial, and what came before it. */
type RoundTripRaise = {
  fromMs: number
  fromLowestMs: number
  fromReceiptMs: number
  /** When the larger window was first full, and how long receipts took for parts sent since. */
  filledAt: number | null
  receiptsMs: number[]
}

function quantile(values: number[], share: number): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length * share)]!
}

function newEpoch(startedAt: number): {
  startedAt: number
  lowestMs: number
  receiptsMs: number[]
  /** Time between receipts for each byte between them. */
  msPerByte: number[]
} {
  return { startedAt, lowestMs: Number.POSITIVE_INFINITY, receiptsMs: [], msPerByte: [] }
}

/**
 * How much may be on its way to one phone, from the delivery rate its receipts measure. The socket's
 * bufferedAmount misses kernel, relay and carrier buffers, where a slow link's backlog really sits.
 */
export class MobileE2EEDeliveryWindow {
  private windowBytes = INITIAL_WINDOW_BYTES
  private sentBytes = 0
  private deliveredBytes = 0
  private deliveredSentAt: number | null = null
  private lastReceipt = 0
  private readonly awaiting: SentPart[] = []
  private roundTripMs: number | null = null
  private readonly recentRates: number[] = []
  private lowestMs = Number.POSITIVE_INFINITY
  private epoch = newEpoch(0)
  private raise: RoundTripRaise | null = null
  /** The late receipts a failed raise showed to be our own queue. */
  private ownQueue = { lowestMs: 0, until: 0 }
  private lastReceiptAt = 0
  private lastElapsedMs = 0

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** 0 while open. A receipt reopens it sooner; without one, each wait lets out about one part. */
  opensInMs(): number {
    const newest = this.awaiting.at(-1)
    if (!newest || !this.isFull()) {
      return 0
    }
    // On a slow link receipts take long but keep coming; letting more out then would only grow its queue.
    const expectedMs = Math.max(2 * (this.roundTripMs ?? 0), 1.5 * this.lastElapsedMs)
    const overdueMs = Math.min(
      MAX_OVERDUE_MS,
      Math.max(MIN_OVERDUE_MS, expectedMs + TARGET_QUEUE_MS)
    )
    return Math.max(0, Math.max(newest.sentAt, this.lastReceiptAt) + overdueMs - this.now())
  }

  private isFull(): boolean {
    return this.sentBytes - this.deliveredBytes >= this.windowBytes
  }

  partBytes(): number {
    if (this.isFull()) {
      // Overdue, so sent only to be heard: a large part each time could outpace a link that collapsed.
      return MIN_PART_BYTES
    }
    return Math.min(MAX_PART_BYTES, Math.max(MIN_PART_BYTES, Math.floor(this.windowBytes / 4)))
  }

  /** Whether sending this many more bytes needs a receipt, so small frames rarely cost one. */
  needsReceipt(bytes: number): boolean {
    const receiptedBytes = this.awaiting.at(-1)?.sentBytes ?? this.deliveredBytes
    return (
      (this.roundTripMs === null && this.awaiting.length === 0) ||
      this.sentBytes + bytes - receiptedBytes >= this.partBytes()
    )
  }

  noteSent(bytes: number): void {
    this.sentBytes += bytes
    if (this.raise && this.raise.filledAt === null && this.isFull()) {
      this.raise.filledAt = this.now()
    }
  }

  /** The receipt number the part of this many bytes must carry. */
  sendWithReceipt(bytes: number): number {
    this.noteSent(bytes)
    this.lastReceipt = (this.lastReceipt + 1) >>> 0
    const sentAt = this.now()
    this.awaiting.push({
      receipt: this.lastReceipt,
      sentAt,
      sentBytes: this.sentBytes,
      deliveredBytes: this.deliveredBytes,
      deliveredSentAt: this.deliveredSentAt ?? sentAt
    })
    if (this.awaiting.length > MAX_AWAITED_PARTS) {
      this.awaiting.shift()
    }
    return this.lastReceipt
  }

  acceptReceipt(receipt: number): void {
    const index = this.awaiting.findIndex((part) => part.receipt === receipt)
    if (index === -1) {
      return
    }
    const part = this.awaiting.splice(0, index + 1).at(-1)!
    const now = this.now()
    const elapsedMs = Math.max(1, now - part.sentAt)
    this.epoch.msPerByte.push((now - this.lastReceiptAt) / (part.sentBytes - this.deliveredBytes))
    this.lastReceiptAt = now
    this.lastElapsedMs = elapsedMs
    this.deliveredBytes = part.sentBytes
    this.deliveredSentAt = part.sentAt
    if (
      this.roundTripMs !== null &&
      elapsedMs > 4 * (this.roundTripMs + TARGET_QUEUE_MS) &&
      part.sentBytes - part.deliveredBytes > 4 * MIN_WINDOW_BYTES
    ) {
      // So late behind so much shows a large queue on a link that collapsed, not a longer path.
      this.epoch = newEpoch(now)
    }
    if (this.raise && this.raise.filledAt !== null && part.sentAt > this.raise.filledAt) {
      this.raise.receiptsMs.push(elapsedMs)
    }
    this.noteRoundTrip(elapsedMs, now)
    // Parts held back by one resent packet land together; the time they took to send bounds that burst.
    const intervalMs = Math.max(elapsedMs, part.sentAt - part.deliveredSentAt)
    this.resize((part.sentBytes - part.deliveredBytes) / intervalMs, elapsedMs)
  }

  private noteRoundTrip(elapsedMs: number, now: number): void {
    this.epoch.lowestMs = Math.min(this.epoch.lowestMs, elapsedMs)
    this.epoch.receiptsMs.push(elapsedMs)
    this.lowestMs = Math.min(this.lowestMs, elapsedMs)
    if (this.roundTripMs === null || elapsedMs <= this.roundTripMs) {
      this.roundTripMs = elapsedMs
    } else if (
      now - this.epoch.startedAt < ROUND_TRIP_EPOCH_MS ||
      this.epoch.msPerByte.length < MIN_EPOCH_RECEIPTS
    ) {
      return
    } else if (this.raise && this.raise.receiptsMs.length < MIN_EPOCH_RECEIPTS) {
      // Too little was sent to fill the larger window, so it proved nothing yet.
    } else if (this.raise && this.onlyGrewQueue(this.raise)) {
      this.ownQueue = { lowestMs: this.epoch.lowestMs, until: now + OWN_QUEUE_MEMORY_MS }
      this.roundTripMs = this.raise.fromMs
      this.lowestMs = this.raise.fromLowestMs
      this.raise = null
    } else if (this.epoch.lowestMs > this.roundTripMs + TARGET_QUEUE_MS) {
      // Every receipt was late: the path got longer, or the link is too slow for even the smallest window.
      const pathMs = this.epoch.lowestMs - Math.max(TARGET_QUEUE_MS / 2, this.smallestQueueMs())
      const knownQueueMs = now < this.ownQueue.until ? this.ownQueue.lowestMs : 0
      this.raise = null
      if (pathMs > this.roundTripMs && this.epoch.lowestMs > knownQueueMs * 1.25) {
        this.raise = {
          fromMs: this.roundTripMs,
          fromLowestMs: this.lowestMs,
          fromReceiptMs: quantile(this.epoch.receiptsMs, 0.5),
          filledAt: null,
          receiptsMs: []
        }
        this.roundTripMs = this.lowestMs = pathMs
      }
    } else {
      this.raise = null
      // Every busy sample includes our own queue. Take off a little more than we aim for, or an
      // estimate once too high would keep the queue that confirms it.
      this.roundTripMs = Math.max(this.lowestMs, this.epoch.lowestMs - TARGET_QUEUE_MS * 1.5)
    }
    this.epoch = newEpoch(now)
  }

  /**
   * Whether receipts got later by about as much as the raise added, as they do on a link already full.
   * A longer path worth the raise had room for most of it.
   */
  private onlyGrewQueue(raise: RoundTripRaise): boolean {
    const addedMs = this.roundTripMs! - raise.fromMs
    return quantile(raise.receiptsMs, 0.5) - raise.fromReceiptMs > addedMs * 0.75
  }

  /**
   * How long the link takes over the smallest window: a wait we cause however long the path is. Skips
   * the closest receipts, as parts held back by a resent packet land together.
   */
  private smallestQueueMs(): number {
    return MIN_WINDOW_BYTES * quantile(this.epoch.msPerByte, 0.3)
  }

  private resize(bytesPerMs: number, elapsedMs: number): void {
    this.recentRates.push(bytesPerMs)
    if (this.recentRates.length > RATE_SAMPLES) {
      this.recentRates.shift()
    }
    const rate = Math.max(...this.recentRates)
    const roundTripMs = this.roundTripMs!
    // Asking for more than the round trip carries is also what lets the window grow.
    const target = rate * (roundTripMs + TARGET_QUEUE_MS)
    if (target > this.windowBytes) {
      this.windowBytes = Math.min(MAX_WINDOW_BYTES, target)
    } else if (elapsedMs > roundTripMs + TARGET_QUEUE_MS) {
      // Only a queue proves the link slower; a low rate alone means there was little to send.
      this.windowBytes = Math.max(MIN_WINDOW_BYTES, this.windowBytes / 2, target)
    }
  }
}
