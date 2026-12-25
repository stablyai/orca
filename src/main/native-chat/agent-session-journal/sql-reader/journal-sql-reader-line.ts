import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import type {
  JournalSqlReaderOperation,
  JournalSqlReaderResult
} from '../journal-sql-reader-protocol'
import type { ReaderSlotRequestOptions } from './journal-sql-reader-coalescing'
import { JOURNAL_SQL_READERS } from './journal-sql-reader-requests'
import type { ReplacedReaderTotals } from './journal-sql-reader-burst-shrink'
import type { JournalReaderRetention } from './journal-sql-reader-retention'
import type { ReaderSlot } from './journal-sql-reader-slot'

type WaitingRead = {
  operation: JournalSqlReaderOperation
  options: ReaderSlotRequestOptions
  seq: number
  enqueuedAt: number
  detachAbort: () => void
  resolve: (result: JournalSqlReaderResult) => void
  reject: (error: unknown) => void
}

const isCleanup = (op: JournalSqlReaderOperation) =>
  op.kind === 'database' && op.operation.kind === 'retired-heads'

/** Shared waiting line for unpinned reads so fast reads take whichever reader is free first. */
export class JournalSqlReaderLine {
  private readonly waiting: WaitingRead[] = []
  private readonly startedSeq = new WeakMap<ReaderSlot, number>()
  private nextSeq = 0

  constructor(
    private readonly slots: readonly ReaderSlot[],
    private readonly isFork: (slot: ReaderSlot) => boolean,
    private readonly startReader: () => ReaderSlot,
    private readonly onSlotUsed: (slot: ReaderSlot) => void
  ) {}

  get isEmpty(): boolean {
    return this.waiting.length === 0
  }

  retention(replaced: ReplacedReaderTotals, outstandingBytes: number): JournalReaderRetention {
    const total: JournalReaderRetention = {
      inFlight: 0,
      unconsumed: 0,
      waiting: this.waiting.length,
      oldestWaitMs: this.waiting.length
        ? Math.max(
            0,
            Date.now() - this.waiting.reduce((min, e) => Math.min(min, e.enqueuedAt), Infinity)
          )
        : 0,
      ...replaced,
      outstandingBytes
    }
    for (const slot of this.slots) {
      const stats = slot.admissionStats()
      total.inFlight += stats.inFlight
      total.unconsumed += stats.unconsumed
      total.waiting += stats.waiting
      total.oldestWaitMs = Math.max(total.oldestWaitMs, stats.oldestWaitMs)
      total.receivedBytes += stats.receivedBytes
      total.consumedBytes += stats.consumedBytes
      total.creditWaitsExpired += stats.creditWaitsExpired
      total.outstandingBytes += stats.unreleasedBytes
    }
    return total
  }

  pinSlot(exclude?: ReaderSlot): ReaderSlot {
    const slot = this.slots
      .filter((s) => !s.failed && !this.isFork(s) && s !== exclude)
      .toSorted(
        (a, b) => Number(a.opening) - Number(b.opening) || a.pendingCount - b.pendingCount
      )[0]
    if (
      (!slot || slot.opening || slot.pendingCount > 0) &&
      this.slots.length < JOURNAL_SQL_READERS
    ) {
      return this.startReader()
    }
    this.onSlotUsed(slot!)
    return slot!
  }

  request(
    operation: JournalSqlReaderOperation,
    options: ReaderSlotRequestOptions = {}
  ): Promise<JournalSqlReaderResult> {
    if (options.signal?.aborted) {
      return Promise.reject(abortSignalReason(options.signal))
    }
    return new Promise((resolve, reject) => {
      const signal = options.signal
      const onAbort = () => {
        const index = this.waiting.indexOf(entry)
        if (index !== -1) {
          this.waiting.splice(index, 1)
          reject(abortSignalReason(signal!))
        }
      }
      const entry: WaitingRead = {
        operation,
        options,
        seq: ++this.nextSeq,
        enqueuedAt: Date.now(),
        detachAbort: () => signal?.removeEventListener('abort', onAbort),
        resolve,
        reject
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (operation.kind === 'database' && operation.operation.kind === 'records') {
        this.waiting.unshift(entry)
      } else {
        this.waiting.push(entry)
      }
      this.serve()
    })
  }

  serve(): void {
    while (this.waiting.length > 0) {
      const idle = this.slots.find(
        (s) => !s.failed && !s.opening && s.pendingCount === 0 && !this.isFork(s)
      )
      if (!idle) {
        break
      }
      const entry = this.waiting.shift()!
      entry.detachAbort()
      this.onSlotUsed(idle)
      idle.request(entry.operation, entry.options).then(entry.resolve, entry.reject)
    }
    if (this.waiting.length === 0) {
      return
    }
    let alive = 0
    let starting = 0
    for (const s of this.slots) {
      if (!s.failed) {
        alive++
        if (s.opening && s.pendingCount === 0 && !this.isFork(s)) {
          starting++
        }
      }
    }
    const demand = this.waiting.filter((e) => !isCleanup(e.operation)).length
    while (this.slots.length < JOURNAL_SQL_READERS) {
      if (starting >= (alive === 0 ? Math.max(1, demand) : demand)) {
        return
      }
      try {
        this.startedSeq.set(this.startReader(), this.nextSeq)
        alive++
        starting++
      } catch (error) {
        if (alive === 0) {
          this.failAll(error instanceof Error ? error : new Error(String(error)))
        }
        return
      }
    }
  }

  onSlotFailed(slot: ReaderSlot, error: Error, wasOpening: boolean): void {
    if (!wasOpening) {
      this.serve()
      return
    }
    if (this.slots.some((s) => !s.failed && !s.opening && !this.isFork(s))) {
      return
    }
    const cutoff = this.startedSeq.get(slot)
    if (cutoff === undefined) {
      if (!this.slots.some((s) => !s.failed)) {
        this.failAll(error)
      }
      return
    }
    const kept: WaitingRead[] = []
    const dropped: WaitingRead[] = []
    for (const entry of this.waiting) {
      ;(entry.seq <= cutoff ? dropped : kept).push(entry)
    }
    this.waiting.splice(0, this.waiting.length, ...kept)
    for (const entry of dropped) {
      entry.detachAbort()
      entry.reject(error)
    }
    if (this.waiting.length > 0) {
      this.serve()
    }
  }

  close(): void {
    this.failAll(new AgentSessionJournalError('journal_closed', 'journal SQL reader is closed'))
  }

  private failAll(error: Error): void {
    for (const entry of this.waiting.splice(0)) {
      entry.detachAbort()
      entry.reject(error)
    }
  }
}
