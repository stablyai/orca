import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { getActiveRpcWorkerWaitRecorder } from '../../../runtime/rpc/callers/active-call'
import { JOURNAL_READER_START_TIMEOUT_MS } from '../journal-sql-failure'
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
  cleanup: boolean
  enqueuedAt: number
  queuedPerfAt?: number
  onWorkerWait?: (ms: number) => void
  detachAbort: () => void
  resolve: (result: JournalSqlReaderResult) => void
  reject: (error: unknown) => void
}

const isCleanup = (op: JournalSqlReaderOperation) =>
  op.kind === 'database' && op.operation.kind === 'retired-heads'

/** Shared waiting line for unpinned reads so fast reads take whichever reader is free first. */
export class JournalSqlReaderLine {
  private readonly priority = new Set<WaitingRead>()
  private readonly queued = new Set<WaitingRead>()
  private cleanupWaiting = 0

  constructor(
    private readonly slots: readonly ReaderSlot[],
    private readonly isHeld: (slot: ReaderSlot) => boolean,
    private readonly startReader: () => ReaderSlot,
    private readonly onSlotUsed: (slot: ReaderSlot) => void
  ) {}

  get isEmpty(): boolean {
    return this.waitingCount === 0
  }

  private get waitingCount(): number {
    return this.priority.size + this.queued.size
  }

  private canServe(slot: ReaderSlot): boolean {
    return !slot.failed && !this.isHeld(slot)
  }

  retention(replaced: ReplacedReaderTotals, outstandingBytes: number): JournalReaderRetention {
    const oldest = Math.min(
      this.priority.values().next().value?.enqueuedAt ?? Infinity,
      this.queued.values().next().value?.enqueuedAt ?? Infinity
    )
    const total: JournalReaderRetention = {
      inFlight: 0,
      unconsumed: 0,
      waiting: this.waitingCount,
      oldestWaitMs: oldest === Infinity ? 0 : Math.max(0, Date.now() - oldest),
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
      .filter((s) => this.canServe(s) && s !== exclude && !s.exportingTranscript)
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

  private findIdleSlot(): ReaderSlot | undefined {
    return this.slots.find((s) => this.canServe(s) && !s.opening && s.pendingCount === 0)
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
      const queue =
        operation.kind === 'database' && operation.operation.kind === 'records'
          ? this.priority
          : this.queued
      const onAbort = () => {
        if (this.drop(queue, entry)) {
          reject(abortSignalReason(signal!))
        }
      }
      const cleanup = isCleanup(operation)
      const onWorkerWait = this.findIdleSlot() ? undefined : getActiveRpcWorkerWaitRecorder()
      const entry: WaitingRead = {
        operation,
        options,
        cleanup,
        enqueuedAt: Date.now(),
        ...(onWorkerWait ? { queuedPerfAt: performance.now(), onWorkerWait } : {}),
        detachAbort: () => signal?.removeEventListener('abort', onAbort),
        resolve,
        reject
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      queue.add(entry)
      this.cleanupWaiting += Number(cleanup)
      this.serve()
    })
  }

  serve(): void {
    while (this.waitingCount > 0) {
      const idle = this.findIdleSlot()
      if (!idle) {
        break
      }
      const queue = this.priority.size > 0 ? this.priority : this.queued
      const entry = queue.values().next().value!
      this.drop(queue, entry)
      this.onSlotUsed(idle)
      idle.request(entry.operation, entry.options).then(entry.resolve, entry.reject)
    }
    if (this.waitingCount === 0 || this.slots.length >= JOURNAL_SQL_READERS) {
      return
    }
    let alive = 0
    let starting = 0
    for (const s of this.slots) {
      if (this.canServe(s)) {
        alive++
        if (s.opening && s.pendingCount === 0) {
          starting++
        }
      }
    }
    const demand = this.waitingCount - this.cleanupWaiting
    while (this.slots.length < JOURNAL_SQL_READERS) {
      if (starting >= (alive === 0 ? Math.max(1, demand) : demand)) {
        return
      }
      try {
        this.startReader()
        alive++
        starting++
      } catch (error) {
        if (alive === 0) {
          this.fail(error instanceof Error ? error : new Error(String(error)))
        }
        return
      }
    }
  }

  onSlotFailed(error: Error, wasOpening: boolean): void {
    if (!wasOpening) {
      this.serve()
      return
    }
    if (this.slots.some((s) => this.canServe(s) && !s.opening)) {
      return
    }
    if (this.slots.some((s) => this.canServe(s))) {
      this.fail(error, Date.now() - JOURNAL_READER_START_TIMEOUT_MS)
      return
    }
    this.fail(error)
  }

  close(): void {
    this.fail(new AgentSessionJournalError('journal_closed', 'journal SQL reader is closed'))
  }

  private drop(queue: Set<WaitingRead>, entry: WaitingRead): boolean {
    if (!queue.delete(entry)) {
      return false
    }
    if (entry.queuedPerfAt !== undefined) {
      entry.onWorkerWait?.(Math.max(0, performance.now() - entry.queuedPerfAt))
      entry.queuedPerfAt = undefined
    }
    this.cleanupWaiting -= Number(entry.cleanup)
    entry.detachAbort()
    return true
  }

  private fail(error: Error, before = Infinity): void {
    for (const queue of [this.priority, this.queued]) {
      for (const entry of queue) {
        if (entry.enqueuedAt <= before) {
          this.drop(queue, entry)
          entry.reject(error)
        }
      }
    }
  }
}
