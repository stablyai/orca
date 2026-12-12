import type { LegacyProofCursor } from './journal-legacy-source-proof'
import type {
  JournalSqlForkReader,
  JournalSqlConversionReader
} from './journal-sql-reader-reservations'
import { ReaderSlot } from './journal-sql-reader-slot'
import type { JournalForkPreparationInput } from './journal-fork-preparation'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import type { JournalOutlineCache } from './journal-domain-outline'
import type { JournalLegacyChatComparison } from './journal-sql-reader-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { JournalSqlDatabaseRead } from './journal-sql-database-read'
import type { JournalSqlPointRead } from './journal-sql-point-read'
import { requestJournalSqlPoint, type BackfillPromptEligibility } from './journal-sql-point-request'
import type { AgentSessionHistoryResult } from '../../../shared/agent-session/agent-session-wire'
import type {
  JournalDomainHistoryFrame,
  JournalDomainHistoryRequest,
  JournalDomainHistoryWork
} from './journal-domain-history-page'
import { JournalReaderAdmission } from './journal-sql-reader-admission'
import { JournalReaderReplyCredit } from './journal-sql-reader-reply-credit'
import {
  sumPoolReaderRetention,
  trackJournalReaderRetention,
  type JournalReaderRetention
} from './journal-sql-reader-retention'
import {
  acquireJournalReaderSlot,
  createReaderPoolIdleShrink,
  createReaderPoolSlotsState,
  prepareSourceReaderRecycle
} from './journal-sql-reader-burst-shrink'
import { JournalSqlReaderCoalescing } from './journal-sql-reader-coalescing'

/** Four WAL readers isolate slow pages; each request executes entirely on its assigned connection. */
export class JournalSqlReaderPool {
  private readonly poolState = createReaderPoolSlotsState()
  private readonly clearConversion = (slot: ReaderSlot) => {
    if (this.conversionSlot === slot) {
      this.conversionSlot = undefined
    }
  }
  private readonly idleShrink = createReaderPoolIdleShrink(
    this.poolState,
    () => !this.closed,
    () => this.reservations(false),
    this.clearConversion
  )
  private reservations(forFork: boolean) {
    return {
      forkSlot: this.forkSlot,
      conversionSlot: this.conversionSlot,
      forFork,
      conversionReserved: this.conversionReservations > 0
    }
  }
  private readonly createSlot = () =>
    new ReaderSlot(
      this.filename,
      this.originalFilename,
      this.workerPath,
      new JournalReaderAdmission(),
      this.replyCredit
    )
  private closed = false
  private closing?: Promise<void>
  private conversionSlot?: ReaderSlot
  private conversionReservations = 0
  private sourceReservations = 0
  private sourceLease?: AbortController
  private sourceRelease?: PromiseWithResolvers<void>
  private forkSlot?: ReaderSlot
  private forkRelease?: PromiseWithResolvers<void>
  private readonly replyCredit = new JournalReaderReplyCredit()
  private readonly coalescing = new JournalSqlReaderCoalescing(
    (operation, options) => {
      try {
        return this.slot().request(operation, options)
      } catch (error) {
        return Promise.reject(error)
      }
    },
    () => this.assertPoolReadable()
  )

  constructor(
    private readonly filename: string,
    private readonly originalFilename: string,
    private readonly workerPath = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'journal-sql-reader-entry.js'
    ),
    private readonly cacheOutline?: (cache: JournalOutlineCache) => void,
    private readonly assertReadable?: () => void,
    private readonly backfillPromptEligibility?: BackfillPromptEligibility
  ) {
    trackJournalReaderRetention(this)
  }

  retention(): JournalReaderRetention {
    return sumPoolReaderRetention(this.poolState, this.replyCredit.outstandingBytes())
  }

  async prepareFork(
    input: JournalForkPreparationInput,
    signal?: AbortSignal
  ): Promise<JournalSqlForkReader> {
    while (this.forkRelease) {
      if (this.closed) {
        throw new Error('journal reader pool is closed')
      }
      throwIfSignalAborted(signal)
      const current = this.forkRelease.promise
      await waitForPromiseWithSignal(current, signal)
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
  domainHistoryFrame(
    request: JournalDomainHistoryRequest,
    work?: JournalDomainHistoryWork,
    signal?: AbortSignal
  ): Promise<JournalDomainHistoryFrame> {
    return this.coalescing.requestDomainHistoryFrame(request, work, signal)
  }

  async prepareConversion(sessionId: string): Promise<JournalSqlConversionReader | null> {
    return this.withSourceReader(true, (reader) => reader.prepareConversion(sessionId))
  }

  /** Null when the original journal is gone. Opens the original, so it waits out a retirement. */
  async compareLegacyChat(sessionId: string): Promise<JournalLegacyChatComparison | null> {
    const response = await this.withSourceReader(false, (reader) =>
      reader.request({ kind: 'legacy-compare', sessionId })
    )
    if (response.type !== 'legacy-compare') {
      throw new Error('journal reader returned no legacy compare')
    }
    return response.result
  }

  async legacyProof(cursor: LegacyProofCursor) {
    const response = await this.withSourceReader(true, (reader) =>
      reader.request({ kind: 'legacy-proof', cursor })
    )
    if (response.type !== 'legacy-proof') {
      throw new Error('legacy proof reader returned no page')
    }
    return response.page
  }

  /** Conversions, compares and proofs open the original, so they wait out a retirement's lease. */
  private async withSourceReader<T>(
    reserveConversion: boolean,
    run: (reader: ReaderSlot) => Promise<T>
  ): Promise<T> {
    this.sourceReservations += 1
    this.conversionReservations += reserveConversion ? 1 : 0
    try {
      await this.releaseSourceLease()
      const reader = reserveConversion
        ? !this.conversionSlot || this.conversionSlot.failed
          ? (this.conversionSlot = this.slot())
          : this.conversionSlot
        : this.slot()
      return await run(reader)
    } finally {
      this.sourceReservations -= 1
      this.conversionReservations -= reserveConversion ? 1 : 0
    }
  }

  async recycleSourceReaders(): Promise<AbortController | null> {
    const busy =
      Boolean(this.forkSlot) || this.conversionReservations > 0 || this.sourceReservations > 0
    if (
      this.closed ||
      this.sourceLease ||
      !prepareSourceReaderRecycle(this.poolState, busy, this.clearConversion)
    ) {
      return null
    }
    const lease = new AbortController()
    this.sourceLease = lease
    this.sourceRelease = Promise.withResolvers<void>()
    this.idleShrink.clear()
    this.conversionSlot = undefined
    try {
      await waitForPromiseWithSignal(Promise.all(this.poolState.retiring.values()), lease.signal)
      return lease
    } catch (error) {
      this.releaseSourceReaders(lease)
      if (lease.signal.aborted) {
        return null
      }
      throw error
    }
  }

  releaseSourceReaders(lease: AbortController): void {
    if (this.sourceLease === lease) {
      this.sourceLease = undefined
      this.sourceRelease?.resolve()
      this.sourceRelease = undefined
    }
  }

  private async releaseSourceLease(): Promise<void> {
    while (this.sourceLease) {
      this.sourceLease.abort()
      await this.sourceRelease?.promise
    }
  }

  async importState(sessionId: string) {
    const response = await this.slot().request({ kind: 'import-state', sessionId })
    if (response.type !== 'import-state') {
      throw new Error('journal reader returned no import state')
    }
    return response.state
  }

  async conversionStorage(sessionId?: string, sizedAt?: string) {
    const response = await this.withSourceReader(true, (reader) =>
      reader.request({ kind: 'conversion-storage', sessionId, sizedAt })
    )
    if (response.type !== 'conversion-storage') {
      throw new Error('journal reader returned no conversion storage')
    }
    return response.storage
  }

  async database(operation: JournalSqlDatabaseRead, options?: { signal?: AbortSignal }) {
    const response = await this.slot(false, operation).request(
      { kind: 'database', operation },
      options
    )
    if (response.type !== 'database') {
      throw new Error('journal reader returned no database result')
    }
    return response.result
  }

  point(request: JournalSqlPointRead, options?: { signal?: AbortSignal }) {
    return requestJournalSqlPoint(
      () => this.coalescing.requestOperation({ kind: 'point', request }, options?.signal),
      request,
      options?.signal,
      this.cacheOutline,
      this.backfillPromptEligibility
    )
  }

  private assertPoolReadable(databaseRead?: JournalSqlDatabaseRead): void {
    if (this.closed) {
      throw new Error('journal SQL reader pool is closed')
    }
    if (databaseRead?.kind !== 'records') {
      this.assertReadable?.()
    }
  }

  private slot(forFork = false, databaseRead?: JournalSqlDatabaseRead): ReaderSlot {
    this.assertPoolReadable(databaseRead)
    const slot = acquireJournalReaderSlot(
      this.poolState,
      this.reservations(forFork),
      this.createSlot,
      this.clearConversion
    )
    this.idleShrink.onSlotUsed(this.poolState.slots.length, this.poolState.slots.indexOf(slot))
    return slot
  }

  close(): Promise<void> {
    this.idleShrink.clear()
    this.coalescing.clear()
    this.sourceLease?.abort()
    this.closed = true
    this.forkRelease?.resolve()
    return (this.closing ??= Promise.all([
      this.sourceRelease?.promise,
      ...this.poolState.retiring.values(),
      ...this.poolState.slots.map((slot) => slot.close())
    ]).then(() => {}))
  }
}

/** The source transaction is released before this reader emits any child page. */
export { JournalSqlForkReader, JournalSqlConversionReader } from './journal-sql-reader-reservations'
