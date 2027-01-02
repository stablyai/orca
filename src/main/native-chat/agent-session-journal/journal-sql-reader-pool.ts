import { JournalTurnOverlapBatch } from './chat-reads/journal-turn-overlap-batch'
import type { LegacyProofCursor } from './legacy-retirement/journal-legacy-source-proof'
import type {
  JournalSqlForkReader,
  JournalSqlConversionReader
} from './sql-reader/journal-sql-reader-reservations'
import { ReaderSlot } from './sql-reader/journal-sql-reader-slot'
import type { JournalForkPreparationInput } from './forks/journal-fork-preparation'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import type { JournalOutlineCache } from './outline/journal-outline-checkpoint'
import type {
  JournalLegacyChatComparison,
  JournalSqlReaderOperation
} from './journal-sql-reader-protocol'
import { AgentSessionJournalError } from './writing/journal-write-guards'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { ReceivedChat } from './forks/chat-move-file-check'
import type { JournalSqlDatabaseRead } from './chat-reads/journal-sql-database-read'
import type { JournalSqlPointRead } from './journal-sql-point-read'
import {
  requestJournalSqlPoint,
  type BackfillPromptEligibility
} from './chat-reads/journal-sql-point-request'
import type { AgentSessionHistoryResult } from '#shared/agent-session/agent-session-wire'
import type {
  JournalDomainHistoryFrame,
  JournalDomainHistoryRequest,
  JournalDomainHistoryWork
} from './history/journal-domain-history-page'
import { JournalReaderAdmission } from './sql-reader/journal-sql-reader-admission'
import { JournalReaderReplyCredit } from './sql-reader/journal-sql-reader-reply-credit'
import {
  trackJournalReaderRetention,
  type JournalReaderRetention
} from './sql-reader/journal-sql-reader-retention'
import {
  JournalSqlReaderIdleShrink,
  retireJournalReaderSlot
} from './sql-reader/journal-sql-reader-burst-shrink'
import {
  JournalSqlReaderCoalescing,
  type ReaderSlotRequestOptions
} from './sql-reader/journal-sql-reader-coalescing'
import { JournalSqlReaderLine } from './sql-reader/journal-sql-reader-line'

/** Four WAL readers isolate slow pages; unpinned reads share one line and run on the first free reader. */
export class JournalSqlReaderPool {
  private readonly overlaps = new JournalTurnOverlapBatch(this)
  private readonly slots: ReaderSlot[] = []
  private readonly retiring = new Set<Promise<void>>()
  private readonly idleShrink = new JournalSqlReaderIdleShrink(this.slots, (index, fullyIdle) => {
    const slot = this.slots[index]!
    const held = fullyIdle
      ? !this.line.isEmpty
      : slot === this.conversionSlot ||
        // The newer reader still opening can't serve reads yet.
        (slot.outdated && this.slots.every((other) => other === slot || other.opening))
    if (this.closed || slot.pendingCount > 0 || slot.opening || slot === this.forkSlot || held) {
      return
    }
    this.retireSlot(slot)
  })
  private closed = false
  private triedNewerHost = false
  private closing?: Promise<void>
  private conversionSlot?: ReaderSlot
  private sourceLease?: AbortController
  private sourceRelease?: PromiseWithResolvers<void>
  private forkSlot?: ReaderSlot
  private forkRelease?: PromiseWithResolvers<void>
  private readonly replyCredit = new JournalReaderReplyCredit()
  private readonly line = new JournalSqlReaderLine(
    this.slots,
    (slot) => slot === this.forkSlot || slot.conversions > 0,
    () => this.createSlot(),
    (slot) => this.idleShrink.onSlotUsed(slot)
  )
  private readonly coalescing = new JournalSqlReaderCoalescing(
    (operation, options) => this.dispatch(operation, options),
    () => this.assertPoolReadable()
  )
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
    private readonly assertReadable?: () => void,
    private readonly backfillPromptEligibility?: BackfillPromptEligibility
  ) {
    trackJournalReaderRetention(this)
  }

  retention(): JournalReaderRetention {
    return this.line.retention(this.replaced, this.replyCredit.outstandingBytes())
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
      await waitForPromiseWithSignal(this.forkRelease.promise, signal)
    }
    throwIfSignalAborted(signal)
    this.assertPoolReadable()
    const slot = this.line.pinSlot(this.conversionSlot)
    this.forkSlot = slot
    this.line.serve()
    const gate = Promise.withResolvers<void>()
    this.forkRelease = gate
    const release = () => {
      if (this.forkRelease === gate) {
        this.forkSlot = undefined
        this.forkRelease = undefined
        gate.resolve()
        this.line.serve()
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

  prepareConversion(sessionId: string): Promise<JournalSqlConversionReader | null> {
    return this.runConversion((slot) => slot.prepareConversion(sessionId))
  }

  /** Null when the original journal is gone. Opens the original, so it waits out a retirement. */
  async compareLegacyChat(sessionId: string): Promise<JournalLegacyChatComparison | null> {
    await this.releaseSourceLease()
    const response = await this.dispatch({ kind: 'legacy-compare', sessionId })
    if (response.type !== 'legacy-compare') {
      throw new Error('journal reader returned no legacy compare')
    }
    return response.result
  }

  async legacyProof(cursor: LegacyProofCursor) {
    const response = await this.runConversion((s) => s.request({ kind: 'legacy-proof', cursor }))
    if (response.type !== 'legacy-proof') {
      throw new Error('legacy proof reader returned no page')
    }
    return response.page
  }

  /** Conversions and the proof open the original, so they wait out a retirement's lease. */
  private async runConversion<T>(run: (slot: ReaderSlot) => Promise<T>): Promise<T> {
    await this.releaseSourceLease()
    if (
      !this.conversionSlot ||
      this.conversionSlot.failed ||
      this.conversionSlot.exportingTranscript
    ) {
      this.assertPoolReadable()
      this.conversionSlot = this.line.pinSlot()
    }
    const pending = run(this.conversionSlot)
    this.line.serve()
    return pending
  }

  async recycleSourceReaders(): Promise<AbortController | null> {
    if (
      this.closed ||
      this.sourceLease ||
      this.forkSlot ||
      !this.line.isEmpty ||
      this.slots.some((slot) => slot.pendingCount !== 0)
    ) {
      return null
    }
    const lease = new AbortController()
    this.sourceLease = lease
    this.sourceRelease = Promise.withResolvers<void>()
    this.idleShrink.clear()
    const retired = this.slots.splice(0)
    this.conversionSlot = undefined
    try {
      await Promise.all([...this.retiring, ...retired.map((slot) => slot.close())])
      return lease
    } catch (error) {
      this.releaseSourceReaders(lease)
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
    if (this.sourceLease) {
      this.sourceLease.abort()
      await this.sourceRelease?.promise
    }
  }

  async checkReceivedChat(chat: ReceivedChat): Promise<void> {
    const response = await this.dispatch({ kind: 'chat-file-check', chat })
    if (response.type !== 'chat-file-checked') {
      throw new Error('journal reader did not check the chat')
    }
  }

  async importState(sessionId: string) {
    const response = await this.dispatch({ kind: 'import-state', sessionId })
    if (response.type !== 'import-state') {
      throw new Error('journal reader returned no import state')
    }
    return response.state
  }

  async conversionStorage(sessionId?: string, sizedAt?: string) {
    const op = { kind: 'conversion-storage', sessionId, sizedAt } as const
    const response = await this.runConversion((slot) => slot.request(op))
    if (response.type !== 'conversion-storage') {
      throw new Error('journal reader returned no conversion storage')
    }
    return response.storage
  }

  async database(operation: JournalSqlDatabaseRead, options?: { signal?: AbortSignal }) {
    const response = await this.dispatch({ kind: 'database', operation }, options)
    if (response.type !== 'database') {
      throw new Error('journal reader returned no database result')
    }
    return response.result
  }

  point(request: JournalSqlPointRead, options?: { signal?: AbortSignal }) {
    const single = () =>
      requestJournalSqlPoint(
        () => this.coalescing.requestOperation({ kind: 'point', request }, options?.signal),
        request,
        options?.signal,
        this.cacheOutline,
        this.backfillPromptEligibility
      )
    // A failed batch must not make healthy peers look unreadable.
    return request.operation.kind === 'turn-ran-since' && !options?.signal
      ? this.overlaps.read(request.sessionId, request.operation.openedAt).catch(single)
      : single()
  }

  private assertPoolReadable(databaseRead?: JournalSqlDatabaseRead): void {
    if (this.closed) {
      throw new AgentSessionJournalError('journal_closed', 'journal SQL reader pool is closed')
    }
    if (databaseRead?.kind !== 'records') {
      this.assertReadable?.()
    }
  }

  private dispatch(operation: JournalSqlReaderOperation, options?: ReaderSlotRequestOptions) {
    this.assertPoolReadable(operation.kind === 'database' ? operation.operation : undefined)
    return this.line.request(operation, options)
  }

  private retireSlot(slot: ReaderSlot): void {
    const index = this.slots.indexOf(slot)
    if (index !== -1) {
      if (slot === this.conversionSlot) {
        this.conversionSlot = undefined
      }
      retireJournalReaderSlot(this.slots, index, this.replaced, this.retiring)
    }
  }

  /** Outdated readers keep serving until one on the newer host is ready, so no read waits for it. */
  private replaceOutdatedReaders(): void {
    const outdated = this.slots.filter((slot) => slot.outdated)
    const idle = outdated.filter(
      (slot) =>
        slot.pendingCount === 0 &&
        !slot.opening &&
        slot !== this.forkSlot &&
        slot !== this.conversionSlot
    )
    const newer = this.slots.find((slot) => !slot.outdated)
    if (newer) {
      if (newer.opening || newer.failed || outdated.length === 0) {
        return
      }
      if (newer.hosted) {
        idle.forEach((slot) => this.retireSlot(slot))
      } else if (newer.pendingCount === 0 && newer !== this.forkSlot) {
        // Its host never started, so it runs in main; the outdated readers are better.
        this.retireSlot(newer)
      }
      return
    }
    if (idle.length === 0 || this.triedNewerHost) {
      return
    }
    this.triedNewerHost = true
    // May be one over the limit until it is ready; closing a reader first would make reads wait.
    try {
      this.createSlot()
    } catch {
      // The outdated readers still work; they close when idle as usual.
    }
  }

  private createSlot(): ReaderSlot {
    const slot: ReaderSlot = new ReaderSlot(
      this.filename,
      this.originalFilename,
      this.workerPath,
      new JournalReaderAdmission(),
      this.replyCredit,
      (failure) => {
        if (!this.closed) {
          if (failure) {
            this.retireSlot(slot)
            this.line.onSlotFailed(failure.error, failure.wasOpening)
          } else {
            this.line.serve()
            this.replaceOutdatedReaders()
          }
        }
      }
    )
    this.slots.push(slot)
    this.idleShrink.onSlotUsed(slot)
    return slot
  }

  close(): Promise<void> {
    this.idleShrink.clear()
    this.coalescing.clear()
    this.sourceLease?.abort()
    this.closed = true
    this.line.close()
    this.forkRelease?.resolve()
    return (this.closing ??= Promise.all([
      this.sourceRelease?.promise,
      ...this.retiring,
      ...this.slots.map((slot) => slot.close())
    ]).then(() => {}))
  }
}

/** The source transaction is released before this reader emits any child page. */
export {
  JournalSqlForkReader,
  JournalSqlConversionReader
} from './sql-reader/journal-sql-reader-reservations'
