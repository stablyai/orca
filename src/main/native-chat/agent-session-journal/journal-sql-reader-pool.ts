import type { LegacyProofCursor } from './journal-legacy-source-proof'
import type {
  JournalSqlForkReader,
  JournalSqlConversionReader
} from './journal-sql-reader-reservations'
import type { ReaderSlot } from './journal-sql-reader-slot'
import type { JournalForkPreparationInput } from './journal-fork-preparation'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import type { JournalOutlineCache } from './journal-domain-outline'
import type {
  JournalLegacyChatComparison,
  JournalSqlReaderOperation
} from './journal-sql-reader-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { JournalSqlDatabaseRead } from './journal-sql-database-read'
import type { JournalSqlPointRead } from './journal-sql-point-read'
import type { AgentSessionHistoryResult } from '../../../shared/agent-session/agent-session-wire'
import type {
  JournalDomainHistoryFrame,
  JournalDomainHistoryRequest,
  JournalDomainHistoryWork
} from './journal-domain-history-page'
import { JournalReaderReplyCredit } from './journal-sql-reader-reply-credit'
import {
  trackJournalReaderRetention,
  type JournalReaderRetention
} from './journal-sql-reader-retention'
import {
  JournalSqlReaderIdleShrink,
  shrinkIdleBurstReaders
} from './journal-sql-reader-burst-shrink'
import {
  JournalSqlReaderSwapGate,
  JournalSqlSourceLease,
  drainReaderSlotsExclusively,
  selectOrCreateReaderSlot,
  sumJournalReaderRetention,
  waitReaderSwapOrSourceLease
} from './journal-sql-reader-swap-gate'

/** Four WAL readers isolate slow pages; each request executes entirely on its assigned connection. */
export class JournalSqlReaderPool {
  private readonly slots: ReaderSlot[] = []
  private readonly retiring = new Set<Promise<void>>()
  private readonly idleShrink = new JournalSqlReaderIdleShrink({
    onBurstShrink: () =>
      !this.closed &&
      shrinkIdleBurstReaders(
        this.slots,
        [this.forkSlot, this.conversionSlot],
        this.replaced,
        this.retiring
      ),
    onWarmShrink: () =>
      !this.closed &&
      shrinkIdleBurstReaders(this.slots, [this.forkSlot], this.replaced, this.retiring, 0, (r) => {
        if (this.conversionSlot === r) {
          this.conversionSlot = undefined
        }
      })
  })
  private closed = false
  private closing?: Promise<void>
  private conversionSlot?: ReaderSlot
  private readonly sourceLease = new JournalSqlSourceLease()
  private readonly swapGate = new JournalSqlReaderSwapGate()
  private forkSlot?: ReaderSlot
  private forkRelease?: PromiseWithResolvers<void>
  private readonly replyCredit = new JournalReaderReplyCredit()
  /** Lifetime totals of readers already replaced, so the pool's totals never go backwards. */
  private readonly replaced = { receivedBytes: 0, consumedBytes: 0, creditWaitsExpired: 0 }

  constructor(
    private readonly filename: string,
    private readonly originalFilename: string,
    private readonly workerPath = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'journal-sql-reader-entry.js'
    ),
    private readonly cacheOutline?: (cache: JournalOutlineCache) => void,
    private readonly assertReadable?: () => void
  ) {
    trackJournalReaderRetention(this)
  }

  retention(): JournalReaderRetention {
    return sumJournalReaderRetention(this.slots, this.replaced, this.replyCredit)
  }

  async prepareFork(
    input: JournalForkPreparationInput,
    signal?: AbortSignal
  ): Promise<JournalSqlForkReader> {
    while (this.forkRelease || this.swapGate.active) {
      if (this.closed) {
        throw new Error('journal reader pool is closed')
      }
      throwIfSignalAborted(signal)
      await (this.swapGate.active
        ? this.swapGate.wait(() => this.closed, signal)
        : waitForPromiseWithSignal(this.forkRelease!.promise, signal))
    }
    throwIfSignalAborted(signal)
    const slot = this.slot(true)
    this.forkSlot = slot
    const gate = Promise.withResolvers<void>()
    this.forkRelease = gate
    const release = () => {
      if (this.forkRelease === gate) {
        this.forkSlot = undefined
        this.forkRelease = undefined
        gate.resolve()
      }
    }
    try {
      return await slot.prepareFork(input, release)
    } catch (error) {
      release()
      throw error
    }
  }

  async domainHistory(request: JournalDomainHistoryRequest): Promise<AgentSessionHistoryResult> {
    return (await this.domainHistoryFrame(request)).result
  }

  /** Aborting withdraws a read still waiting for admission. */
  async domainHistoryFrame(
    request: JournalDomainHistoryRequest,
    work?: JournalDomainHistoryWork,
    signal?: AbortSignal
  ): Promise<JournalDomainHistoryFrame> {
    const response = await this.sendAfterSwap(
      { kind: 'domain-history', request, ...(work ? { work } : {}) },
      { signal }
    )
    if (response.type !== 'page') {
      throw new Error('journal reader returned no domain history page')
    }
    return {
      result: response.result,
      ...(response.work ? { work: response.work } : {}),
      ...(response.acceptedUnopened === undefined
        ? {}
        : { acceptedUnopened: response.acceptedUnopened })
    }
  }

  async prepareConversion(sessionId: string): Promise<JournalSqlConversionReader | null> {
    while (this.swapGate.active || this.sourceLease.active) {
      await waitReaderSwapOrSourceLease(this.swapGate, this.sourceLease, () => this.closed)
    }
    return this.conversionSlotOrNew().prepareConversion(sessionId)
  }

  /** Null when the original journal is gone. Opens the original, so it waits out a retirement. */
  async compareLegacyChat(sessionId: string): Promise<JournalLegacyChatComparison | null> {
    const response = await this.sendAfterSourceLease({ kind: 'legacy-compare', sessionId }, false)
    if (response.type !== 'legacy-compare') {
      throw new Error('journal reader returned no legacy compare')
    }
    return response.result
  }

  async legacyProof(cursor: LegacyProofCursor) {
    const response = await this.sendAfterSourceLease({ kind: 'legacy-proof', cursor }, true)
    if (response.type !== 'legacy-proof') {
      throw new Error('legacy proof reader returned no page')
    }
    return response.page
  }

  private conversionSlotOrNew(): ReaderSlot {
    if (!this.conversionSlot || this.conversionSlot.failed) {
      this.conversionSlot = this.slot()
    }
    return this.conversionSlot
  }

  private async sendAfterSwap(
    operation: JournalSqlReaderOperation,
    options: { databaseRead?: JournalSqlDatabaseRead; signal?: AbortSignal } = {}
  ) {
    while (this.swapGate.active) {
      await this.swapGate.wait(() => this.closed, options.signal)
    }
    return this.slot(false, options.databaseRead).request(operation, { signal: options.signal })
  }

  private async sendAfterSourceLease(
    operation: JournalSqlReaderOperation,
    useConversionSlot: boolean
  ) {
    while (this.swapGate.active || this.sourceLease.active) {
      await waitReaderSwapOrSourceLease(this.swapGate, this.sourceLease, () => this.closed)
    }
    return (useConversionSlot ? this.conversionSlotOrNew() : this.slot()).request(operation)
  }

  private drainWithExclusive<T>(enter: () => T, revert: (token: T) => void): Promise<T | null> {
    return drainReaderSlotsExclusively(
      {
        closed: this.closed,
        swapActive: this.swapGate.active,
        sourceActive: this.sourceLease.active,
        forkActive: Boolean(this.forkSlot),
        slots: this.slots,
        retiring: this.retiring,
        clearIdleShrink: () => this.idleShrink.clear(),
        clearConversionSlot: () => {
          this.conversionSlot = undefined
        }
      },
      enter,
      revert
    )
  }

  recycleSourceReaders(): Promise<AbortController | null> {
    return this.drainWithExclusive(
      () => this.sourceLease.enter(),
      (lease) => this.sourceLease.release(lease)
    )
  }

  /** Closes every open reader worker and pauses new reads until the returned releaser runs. */
  suspendForSwap(): Promise<(() => void) | null> {
    return this.drainWithExclusive(
      () => this.swapGate.enter(),
      (release) => release()
    )
  }

  releaseSourceReaders(lease: AbortController): void {
    this.sourceLease.release(lease)
  }

  async importState(sessionId: string) {
    const response = await this.sendAfterSwap({ kind: 'import-state', sessionId })
    if (response.type !== 'import-state') {
      throw new Error('journal reader returned no import state')
    }
    return response.state
  }

  async conversionStorage(sessionId?: string, sizedAt?: string) {
    const response = await this.sendAfterSourceLease(
      { kind: 'conversion-storage', sessionId, sizedAt },
      true
    )
    if (response.type !== 'conversion-storage') {
      throw new Error('journal reader returned no conversion storage')
    }
    return response.storage
  }

  async database(operation: JournalSqlDatabaseRead, options?: { signal?: AbortSignal }) {
    const response = await this.sendAfterSwap(
      { kind: 'database', operation },
      { databaseRead: operation, signal: options?.signal }
    )
    if (response.type !== 'database') {
      throw new Error('journal reader returned no database result')
    }
    return response.result
  }

  async point(request: JournalSqlPointRead, options?: { signal?: AbortSignal }) {
    const response = await this.sendAfterSwap({ kind: 'point', request }, options)
    if (response.type !== 'point') {
      throw new Error('journal reader returned no point result')
    }
    if (response.result.kind === 'conversation-outline' && response.result.cache) {
      const { cache, ...result } = response.result
      this.cacheOutline?.(cache)
      return result
    }
    return response.result
  }

  private slot(forFork = false, databaseRead?: JournalSqlDatabaseRead): ReaderSlot {
    if (this.closed) {
      throw new Error('journal SQL reader pool is closed')
    }
    if (databaseRead?.kind !== 'records') {
      this.assertReadable?.()
    }
    const slot = selectOrCreateReaderSlot({
      slots: this.slots,
      forkSlot: this.forkSlot,
      conversionSlot: this.conversionSlot,
      forFork,
      replaced: this.replaced,
      retiring: this.retiring,
      filename: this.filename,
      originalFilename: this.originalFilename,
      workerPath: this.workerPath,
      replyCredit: this.replyCredit
    })
    this.idleShrink.onSlotUsed(this.slots.length, this.slots.indexOf(slot))
    return slot
  }

  close(): Promise<void> {
    this.idleShrink.clear()
    this.sourceLease.abort()
    this.closed = true
    this.forkRelease?.resolve()
    this.swapGate.close()
    return (this.closing ??= Promise.all([
      this.sourceLease.promise,
      ...this.retiring,
      ...this.slots.map((slot) => slot.close())
    ]).then(() => {}))
  }
}

/** The source transaction is released before this reader emits any child page. */
export { JournalSqlForkReader, JournalSqlConversionReader } from './journal-sql-reader-reservations'
