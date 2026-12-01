import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { ReaderSlot } from './journal-sql-reader-slot'
import { JOURNAL_SQL_READERS } from './journal-sql-reader-requests'
import { JournalReaderAdmission } from './journal-sql-reader-admission'
import type { JournalReaderReplyCredit } from './journal-sql-reader-reply-credit'
import type { JournalReaderRetention } from './journal-sql-reader-retention'
import { retireJournalReaderSlot } from './journal-sql-reader-burst-shrink'

/** Exclusive pause gate that blocks new reader requests while the live DB file is swapped. */
export class JournalSqlReaderSwapGate {
  private gate?: PromiseWithResolvers<void>

  get active(): boolean {
    return this.gate !== undefined
  }

  enter(): () => void {
    const gate = Promise.withResolvers<void>()
    this.gate = gate
    return () => {
      if (this.gate === gate) {
        this.gate = undefined
        gate.resolve()
      }
    }
  }

  async wait(isClosed: () => boolean, signal?: AbortSignal): Promise<void> {
    while (this.gate) {
      if (isClosed()) {
        throw new Error('journal reader pool is closed')
      }
      throwIfSignalAborted(signal)
      await waitForPromiseWithSignal(this.gate.promise, signal)
    }
  }

  close(): void {
    const gate = this.gate
    this.gate = undefined
    gate?.resolve()
  }
}

/** Coordinates exclusive source-retirement leases so conversions wait out a retirement. */
export class JournalSqlSourceLease {
  private lease?: AbortController
  private releaseWaiter?: PromiseWithResolvers<void>

  get active(): boolean {
    return this.lease !== undefined
  }

  get promise(): Promise<void> | undefined {
    return this.releaseWaiter?.promise
  }

  enter(): AbortController {
    const lease = new AbortController()
    this.lease = lease
    this.releaseWaiter = Promise.withResolvers<void>()
    return lease
  }

  release(lease: AbortController): void {
    if (this.lease === lease) {
      this.lease = undefined
      this.releaseWaiter?.resolve()
      this.releaseWaiter = undefined
    }
  }

  async waitOut(): Promise<void> {
    if (this.lease) {
      this.lease.abort()
      await this.releaseWaiter?.promise
    }
  }

  abort(): void {
    this.lease?.abort()
  }
}

export async function waitReaderSwapOrSourceLease(
  swapGate: JournalSqlReaderSwapGate,
  sourceLease: JournalSqlSourceLease,
  isClosed: () => boolean
): Promise<void> {
  while (swapGate.active || sourceLease.active) {
    await (swapGate.active ? swapGate.wait(isClosed) : sourceLease.waitOut())
  }
}

export async function drainReaderSlotsExclusively<T>(
  guard: {
    closed: boolean
    swapActive: boolean
    sourceActive: boolean
    forkActive: boolean
    slots: ReaderSlot[]
    retiring: Set<Promise<void>>
    clearIdleShrink: () => void
    clearConversionSlot: () => void
  },
  enter: () => T,
  revert: (token: T) => void
): Promise<T | null> {
  if (
    guard.closed ||
    guard.swapActive ||
    guard.sourceActive ||
    guard.forkActive ||
    guard.slots.some((slot) => slot.pendingCount !== 0)
  ) {
    return null
  }
  const token = enter()
  try {
    guard.clearIdleShrink()
    const retired = guard.slots.splice(0)
    guard.clearConversionSlot()
    await Promise.all([...guard.retiring, ...retired.map((slot) => slot.close())])
    return token
  } catch (error) {
    revert(token)
    throw error
  }
}

export function selectOrCreateReaderSlot(pool: {
  slots: ReaderSlot[]
  forkSlot?: ReaderSlot
  conversionSlot?: ReaderSlot
  forFork: boolean
  replaced: { receivedBytes: number; consumedBytes: number; creditWaitsExpired: number }
  retiring: Set<Promise<void>>
  filename: string
  originalFilename: string
  workerPath: string
  replyCredit: JournalReaderReplyCredit
}): ReaderSlot {
  for (let index = pool.slots.length - 1; index >= 0; index--) {
    if (pool.slots[index]!.failed) {
      retireJournalReaderSlot(pool.slots, index, pool.replaced, pool.retiring)
    }
  }
  let slot = pool.slots
    .filter((s) => s !== pool.forkSlot && (!pool.forFork || s !== pool.conversionSlot))
    .toSorted((a, b) => a.pendingCount - b.pendingCount)[0]
  if ((!slot || slot.pendingCount > 0) && pool.slots.length < JOURNAL_SQL_READERS) {
    slot = new ReaderSlot(
      pool.filename,
      pool.originalFilename,
      pool.workerPath,
      new JournalReaderAdmission(),
      pool.replyCredit
    )
    pool.slots.push(slot)
  }
  return slot!
}

export function sumJournalReaderRetention(
  slots: readonly ReaderSlot[],
  replaced: { receivedBytes: number; consumedBytes: number; creditWaitsExpired: number },
  replyCredit: JournalReaderReplyCredit
): JournalReaderRetention {
  const total: JournalReaderRetention = {
    inFlight: 0,
    unconsumed: 0,
    waiting: 0,
    oldestWaitMs: 0,
    ...replaced,
    outstandingBytes: replyCredit.outstandingBytes()
  }
  for (const slot of slots) {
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
