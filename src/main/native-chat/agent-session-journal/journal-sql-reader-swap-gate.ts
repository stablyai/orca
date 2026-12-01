import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import type { ReaderSlot } from './journal-sql-reader-slot'
import type { JournalReaderReplyCredit } from './journal-sql-reader-reply-credit'
import type { JournalReaderRetention } from './journal-sql-reader-retention'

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
