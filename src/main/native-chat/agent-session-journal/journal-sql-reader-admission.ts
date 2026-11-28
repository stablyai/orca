import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import type { JournalSqlReaderOperation } from './journal-sql-reader-protocol'

/**
 * Four reader workers bound concurrency, not outstanding requests: every request posted at once
 * becomes a reply main must hold. Each reader admits this many reads at a time in FIFO, so the
 * pool has at most eight out and a slow read holds only its own reader's share while least-pending
 * selection steers new reads elsewhere. Reply bytes are bounded separately by the reply credit.
 */
export const JOURNAL_READER_ADMITTED_READS = 2

export type JournalReaderTicket = {
  /** The reply reached main, carrying `bytes` when its reader charged it. */
  received(bytes: number): void
  /** Main finished with the reply, or the read ended without one. */
  consumed(): void
}

type Waiter = { since: number; admit: (ticket: JournalReaderTicket) => void }

export type JournalReaderAdmissionStats = {
  /** Requests a reader holds whose reply main has not received. */
  inFlight: number
  /** Replies main received but has not finished with. */
  unconsumed: number
  waiting: number
  oldestWaitMs: number
  /** Cumulative charged reply bytes. */
  receivedBytes: number
  consumedBytes: number
  /** Replies a reader posted after giving up waiting for credit: a leak or a stuck main. */
  creditWaitsExpired: number
}

export class JournalReaderAdmission {
  private inFlight = 0
  private unconsumed = 0
  private receivedBytes = 0
  private consumedBytes = 0
  private creditWaitsExpired = 0
  private readonly waiting = new Set<Waiter>()

  constructor(
    private readonly reads = JOURNAL_READER_ADMITTED_READS,
    private readonly now: () => number = Date.now
  ) {}

  /** Aborting withdraws a read still waiting; one already admitted runs to its reply. */
  admit(signal?: AbortSignal): Promise<JournalReaderTicket> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    if (this.waiting.size === 0 && this.fits()) {
      return Promise.resolve(this.ticket())
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        since: this.now(),
        admit: (ticket) => {
          signal?.removeEventListener('abort', withdraw)
          resolve(ticket)
        }
      }
      const withdraw = () => {
        if (this.waiting.delete(waiter)) {
          reject(signal?.reason)
        }
      }
      signal?.addEventListener('abort', withdraw, { once: true })
      this.waiting.add(waiter)
    })
  }

  creditWaitExpired(): void {
    this.creditWaitsExpired += 1
  }

  stats(): JournalReaderAdmissionStats {
    const oldest = this.waiting.values().next()
    return {
      inFlight: this.inFlight,
      unconsumed: this.unconsumed,
      waiting: this.waiting.size,
      oldestWaitMs: oldest.done ? 0 : this.now() - oldest.value.since,
      receivedBytes: this.receivedBytes,
      consumedBytes: this.consumedBytes,
      creditWaitsExpired: this.creditWaitsExpired
    }
  }

  private fits(): boolean {
    return this.inFlight + this.unconsumed < this.reads
  }

  private ticket(): JournalReaderTicket {
    this.inFlight += 1
    let state: 'in-flight' | 'received' | 'consumed' = 'in-flight'
    let charged = 0
    return {
      received: (bytes) => {
        if (state === 'in-flight') {
          state = 'received'
          charged = bytes
          this.inFlight -= 1
          this.unconsumed += 1
          this.receivedBytes += bytes
        }
      },
      consumed: () => {
        if (state === 'consumed') {
          return
        }
        if (state === 'in-flight') {
          this.inFlight -= 1
        } else {
          this.unconsumed -= 1
          this.consumedBytes += charged
        }
        state = 'consumed'
        this.admitWaiting()
      }
    }
  }

  private admitWaiting(): void {
    for (const waiter of this.waiting) {
      if (!this.fits()) {
        return
      }
      this.waiting.delete(waiter)
      waiter.admit(this.ticket())
    }
  }
}

/** Releases free reader state others wait on, and the record set opens every chat. */
export function journalReaderOperationAdmitted(operation: JournalSqlReaderOperation): boolean {
  switch (operation.kind) {
    case 'fork-release':
    case 'conversion-release':
      return false
    case 'database':
      return operation.operation.kind !== 'records'
    case 'conversion-page':
    case 'conversion-prepare':
    case 'conversion-storage':
    case 'domain-history':
    case 'fork-next':
    case 'fork-prepare':
    case 'import-state':
    case 'legacy-compare':
    case 'legacy-proof':
    case 'point':
      return true
  }
}

export function isContinuationExportOperation(operation: JournalSqlReaderOperation): boolean {
  return (
    operation.kind === 'point' &&
    (operation.request.operation.kind === 'continuation-spill' ||
      operation.request.operation.kind === 'continuation-context')
  )
}

export function hasIsolatedPendingRead(
  pending: ReadonlyMap<number, { operation: JournalSqlReaderOperation; cancelled?: boolean }>
): boolean {
  for (const entry of pending.values()) {
    if (entry.cancelled || isContinuationExportOperation(entry.operation)) {
      return true
    }
  }
  return false
}

export function selectJournalReaderSlot<
  TSlot extends { pendingCount: number; isolatedFromRegularReads: boolean }
>(
  slots: readonly TSlot[],
  excluded: { forkSlot?: TSlot; conversionSlot?: TSlot; forFork: boolean }
): TSlot | undefined {
  const eligible = slots.filter(
    (slot) => slot !== excluded.forkSlot && (!excluded.forFork || slot !== excluded.conversionSlot)
  )
  const preferred = eligible.filter((slot) => !slot.isolatedFromRegularReads)
  return (preferred.length > 0 ? preferred : eligible).toSorted(
    (a, b) => a.pendingCount - b.pendingCount
  )[0]
}

type ContinuationWaiter = { admit: () => void; reject: (error: Error) => void }

/** Bounds concurrent continuation exports so control reads (Stop, send) always retain a free reader. */
export class JournalContinuationExportGate {
  private active = 0
  private closed = false
  private readonly waiters = new Set<ContinuationWaiter>()

  constructor(private readonly limit: number) {}

  get busy(): boolean {
    return this.active > 0 || this.waiters.size > 0
  }

  async run<T>(gated: boolean, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    if (!gated) {
      return fn()
    }
    await this.acquire(signal)
    try {
      return await fn()
    } finally {
      this.release()
    }
  }

  acquire(signal?: AbortSignal): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('journal SQL reader pool is closed'))
    }
    throwIfSignalAborted(signal)
    if (this.waiters.size === 0 && this.active < this.limit) {
      this.active += 1
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => signal?.removeEventListener('abort', aborted)
      const waiter: ContinuationWaiter = {
        admit: () => {
          cleanup()
          resolve()
        },
        reject: (error) => {
          cleanup()
          reject(error)
        }
      }
      const aborted = () => {
        if (this.waiters.delete(waiter)) {
          reject(signal?.reason)
        }
      }
      signal?.addEventListener('abort', aborted, { once: true })
      this.waiters.add(waiter)
    })
  }

  release(): void {
    this.active = Math.max(0, this.active - 1)
    if (this.closed || this.active >= this.limit) {
      return
    }
    const next = this.waiters.values().next()
    if (!next.done) {
      this.waiters.delete(next.value)
      this.active += 1
      next.value.admit()
    }
  }

  close(error: Error): void {
    this.closed = true
    for (const waiter of this.waiters) {
      waiter.reject(error)
    }
    this.waiters.clear()
  }
}
