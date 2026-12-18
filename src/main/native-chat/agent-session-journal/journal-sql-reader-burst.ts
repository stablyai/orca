import { abortSignalReason } from '../../../shared/concurrency/abort-signal-reason'
import { JOURNAL_READER_ADMITTED_READS } from './journal-sql-reader-admission'
import type { ReaderSlotRequestOptions } from './journal-sql-reader-coalescing'
import type {
  JournalSqlReaderOperation,
  JournalSqlReaderResult
} from './journal-sql-reader-protocol'
import { JOURNAL_SQL_READERS } from './journal-sql-reader-requests'
import type { ReaderSlot } from './journal-sql-reader-slot'
import { AgentSessionJournalError } from './writing/journal-write-guards'

const OPENING_READS = JOURNAL_SQL_READERS * JOURNAL_READER_ADMITTED_READS
// A new worker can take ~100 ms. Grow on stalled or aging reads, even if other reads keep finishing.
const GROW_AFTER_MS = 32
const PROGRESS_INTERVAL_MS = 4

function isStartupRead(operation: JournalSqlReaderOperation): boolean {
  if (operation.kind !== 'database') {
    return operation.kind === 'import-state'
  }
  const read = operation.operation
  return (
    read.kind === 'retired-heads' ||
    (read.kind === 'pr-watch' && read.operation.kind === 'watch-chats')
  )
}

export function shouldOpenReader(
  count: number,
  slot: ReaderSlot | undefined,
  operation?: JournalSqlReaderOperation
): boolean {
  if (count >= JOURNAL_SQL_READERS || slot?.pendingCount === 0) {
    return false
  }
  // Discovery, cleanup and import checks race the first reader's startup.
  if (
    count === 1 &&
    slot &&
    slot.pendingCount < OPENING_READS &&
    operation &&
    isStartupRead(operation)
  ) {
    return !slot.openingReads?.every(isStartupRead)
  }
  return true
}

export function compareSlots(a: ReaderSlot, b: ReaderSlot): number {
  return a.pendingCount - b.pendingCount || Number(a.isOpening) - Number(b.isOpening)
}

type WaitingRead = {
  since: number
  start(): void
  cancel(reason: Error): void
}

/** Wait for the first free reader before binding a read to a connection or taking admission credit. */
export class JournalSqlReaderBurst {
  private readonly waiting = new Set<WaitingRead>()
  private timer?: NodeJS.Timeout
  private progressed = false

  constructor(
    private readonly slots: readonly ReaderSlot[],
    private readonly reserved: () => boolean,
    private readonly select: (operation: JournalSqlReaderOperation) => ReaderSlot,
    private readonly open: () => void
  ) {}

  get size(): number {
    return this.waiting.size
  }

  get oldestWaitMs(): number {
    const first = this.waiting.values().next().value
    return first ? Math.floor(performance.now() - first.since) : 0
  }

  private canWaitForReader(): boolean {
    let ready = 0
    for (const slot of this.slots) {
      if (slot.failed) {
        return false
      }
      if (!slot.isOpening) {
        if (slot.pendingCount === 0) {
          return false
        }
        ready++
      }
    }
    return ready > 0 && ready < JOURNAL_SQL_READERS
  }

  request(
    operation: JournalSqlReaderOperation,
    options?: ReaderSlotRequestOptions
  ): Promise<JournalSqlReaderResult> {
    const send = () => this.select(operation).request(operation, options)
    const signal = options?.signal
    if (signal?.aborted) {
      return Promise.reject(abortSignalReason(signal))
    }
    if (
      this.reserved() ||
      (operation.kind === 'database' && operation.operation.kind === 'records')
    ) {
      return send()
    }
    if (!this.canWaitForReader()) {
      if (this.waiting.size) {
        this.drain()
      }
      return send()
    }
    const result = Promise.withResolvers<JournalSqlReaderResult>()
    const abort = () => entry.cancel(abortSignalReason(signal!))
    const remove = () => {
      this.waiting.delete(entry)
      signal?.removeEventListener('abort', abort)
      if (this.waiting.size === 0) {
        clearTimeout(this.timer)
        this.timer = undefined
      }
    }
    const entry: WaitingRead = {
      since: performance.now(),
      start: () => {
        remove()
        try {
          result.resolve(send())
        } catch (error) {
          result.reject(error)
        }
      },
      cancel: (reason) => {
        remove()
        result.reject(reason)
      }
    }
    this.waiting.add(entry)
    signal?.addEventListener('abort', abort, { once: true })
    if (!this.timer) {
      this.watchProgress()
    }
    return result.promise
  }

  private watchProgress(): void {
    this.progressed = false
    const timer = setTimeout(() => {
      // Poll replies already queued behind a busy main loop before opening another reader.
      setImmediate(() => {
        if (this.timer !== timer) {
          return
        }
        if (this.progressed && this.oldestWaitMs < GROW_AFTER_MS) {
          this.watchProgress()
        } else {
          this.expand()
        }
      })
    }, PROGRESS_INTERVAL_MS)
    this.timer = timer
  }

  private expand(): void {
    if (this.reserved() || this.slots.some((slot) => slot.failed)) {
      this.drain()
      return
    }
    const opening = this.slots.filter((slot) => slot.isOpening && slot.pendingCount === 0).length
    const needed = Math.min(this.waiting.size - opening, JOURNAL_SQL_READERS - this.slots.length)
    try {
      for (let i = 0; i < needed; i++) {
        this.open()
      }
    } catch {
      // Dispatch normally so the caller receives a spawn failure.
      this.drain()
      return
    }
    if (opening || needed > 0) {
      // Keep work available to the first reader to free up while the new ones start.
      this.timer = setTimeout(() => this.expand(), GROW_AFTER_MS)
    } else {
      this.drain()
    }
  }

  available(): void {
    if (this.waiting.size && !this.reserved()) {
      this.progressed = true
      this.waiting.values().next().value?.start()
    }
  }

  private drain(): void {
    for (const entry of this.waiting) {
      entry.start()
    }
  }

  close(): void {
    for (const entry of this.waiting) {
      entry.cancel(new AgentSessionJournalError('journal_closed', 'journal SQL reader is closed'))
    }
  }
}
