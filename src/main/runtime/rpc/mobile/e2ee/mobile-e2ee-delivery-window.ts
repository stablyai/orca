const INITIAL_WINDOW_BYTES = 16 * 1024
const MIN_WINDOW_BYTES = 4 * 1024
const MAX_WINDOW_BYTES = 8 * 1024 * 1024
const MIN_PART_BYTES = 2 * 1024
// Small enough that a link that suddenly slows still finishes one within the phone's liveness checks.
const MAX_PART_BYTES = 32 * 1024
// Bytes kept queued past what the link holds: enough to stay busy, little enough that urgent frames wait about this long.
const TARGET_QUEUE_MS = 500
// A path's floor round trip can rise (e.g. a cell handover), so it is measured again this often.
const ROUND_TRIP_EPOCH_MS = 10_000
// Resending a lost packet delays receipts without the link being slower, so the best recent rate counts.
const RATE_SAMPLES = 8

type SentPart = {
  receipt: number
  sentAt: number
  sentBytes: number
  /** What had been delivered when this was sent, and when the last of that was sent. */
  deliveredBytes: number
  deliveredSentAt: number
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
  private epoch = { startedAt: 0, lowestMs: Number.POSITIVE_INFINITY }

  constructor(private readonly now: () => number = () => performance.now()) {}

  isOpen(): boolean {
    // Only a receipt can reopen the window, so with none due it must not stay shut.
    return this.awaiting.length === 0 || this.sentBytes - this.deliveredBytes < this.windowBytes
  }

  partBytes(): number {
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
  }

  /** The receipt number the part of this many bytes must carry. */
  sendWithReceipt(bytes: number): number {
    this.sentBytes += bytes
    this.lastReceipt = (this.lastReceipt + 1) >>> 0
    const sentAt = this.now()
    this.awaiting.push({
      receipt: this.lastReceipt,
      sentAt,
      sentBytes: this.sentBytes,
      deliveredBytes: this.deliveredBytes,
      deliveredSentAt: this.deliveredSentAt ?? sentAt
    })
    return this.lastReceipt
  }

  acceptReceipt(receipt: number): void {
    const index = this.awaiting.findIndex((part) => part.receipt === receipt)
    if (index === -1) {
      return
    }
    const part = this.awaiting.splice(0, index + 1).at(-1)!
    this.deliveredBytes = part.sentBytes
    this.deliveredSentAt = part.sentAt
    const now = this.now()
    const elapsedMs = Math.max(1, now - part.sentAt)
    this.noteRoundTrip(elapsedMs, now)
    // Parts held back by one resent packet land together; the time they took to send bounds that burst.
    const intervalMs = Math.max(elapsedMs, part.sentAt - part.deliveredSentAt)
    this.resize((part.sentBytes - part.deliveredBytes) / intervalMs, elapsedMs)
  }

  private noteRoundTrip(elapsedMs: number, now: number): void {
    this.lowestMs = Math.min(this.lowestMs, elapsedMs)
    this.epoch.lowestMs = Math.min(this.epoch.lowestMs, elapsedMs)
    if (this.roundTripMs === null || elapsedMs <= this.roundTripMs) {
      this.roundTripMs = elapsedMs
    } else if (now - this.epoch.startedAt >= ROUND_TRIP_EPOCH_MS) {
      // Every busy sample includes our own queue. Take off a little more than we aim for, or an
      // estimate once too high would keep the queue that confirms it.
      this.roundTripMs = Math.min(
        this.roundTripMs * 1.5,
        Math.max(this.lowestMs, this.epoch.lowestMs - TARGET_QUEUE_MS * 1.5)
      )
    } else {
      return
    }
    this.epoch = { startedAt: now, lowestMs: Number.POSITIVE_INFINITY }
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
