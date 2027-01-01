import { collectProviderHistory } from '../provider-history/journal-provider-history-pages'
import type { JournalForkPreparationInput } from '../forks/journal-fork-preparation'
import { JournalSqlConversionReader, JournalSqlForkReader } from './journal-sql-reader-reservations'
import { JournalReaderRunningRecord, type PendingRead } from './journal-sql-reader-running'

import { spawnJournalSqlReader, type JournalSqlReaderWorker } from './journal-sql-reader-spawn'

import * as journalSqlFailure from '../journal-sql-failure'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { unrefTimer } from '#shared/timers/unref-timer'
import {
  claimJournalReaderRecord,
  describeJournalReaderOperation,
  journalReaderThreadId,
  releaseJournalReaderRecord
} from './journal-sql-reader-requests'

import type {
  JournalSqlReaderClose,
  JournalSqlReaderOperation,
  JournalSqlReaderReply,
  JournalSqlReaderRequest,
  JournalSqlReaderResult
} from '../journal-sql-reader-protocol'

import {
  JournalReaderAdmission,
  journalReaderOperationAdmitted,
  type JournalReaderTicket
} from './journal-sql-reader-admission'
import type {
  JournalReaderReplyCredit,
  JournalReaderReplyCreditClaim
} from './journal-sql-reader-reply-credit'
import { reportSlowReaderReply } from './journal-read-snapshot-span'
import type { ReaderSlotRequestOptions } from './journal-sql-reader-coalescing'

/** A reader closes in milliseconds; one that doesn't answer is terminated after this. */
const READER_CLOSE_TIMEOUT_MS = 2_000

export class ReaderSlot {
  private readonly worker: JournalSqlReaderWorker
  private nextId = 0
  private readonly pending = new Map<number, PendingRead>()
  opening = true
  private readonly running: JournalReaderRunningRecord
  failed = false
  private failure?: Error
  conversions = 0
  private readonly ready = Promise.withResolvers<void>()
  private readonly exited = Promise.withResolvers<void>()
  private workerExited = false
  private closing?: Promise<void>
  private readonly credit: JournalReaderReplyCreditClaim | undefined

  /** `unreleasedBytes`: relayed by a hosted reader, not yet released; in-process ones use credit. */
  admissionStats() {
    return { ...this.admission.stats(), unreleasedBytes: this.worker.unreleasedBytes ?? 0 }
  }

  get pendingCount(): number {
    return this.pending.size + this.conversions
  }

  get outdated(): boolean {
    return this.worker.outdated === true
  }

  /** False for one that moved into main, whose memory the reader process exists to spare. */
  get hosted(): boolean {
    return journalReaderThreadId(this.worker) === null
  }

  get exportingTranscript(): boolean {
    const op = this.pending.values().next().value?.operation
    return op?.kind === 'point' && op.request.operation.kind === 'continuation-transcript'
  }

  constructor(
    filename: string,
    originalFilename: string,
    workerPath: string,
    private readonly admission = new JournalReaderAdmission(Infinity),
    replyCredit?: JournalReaderReplyCredit,
    private readonly onState?: (failure?: { error: Error; wasOpening: boolean }) => void
  ) {
    this.credit = replyCredit?.claim()
    try {
      this.worker = spawnJournalSqlReader(
        workerPath,
        { filename, originalFilename },
        this.credit && { replyCredit: this.credit.grant }
      )
    } catch (error) {
      this.credit?.retire()
      throw error
    }
    this.running = new JournalReaderRunningRecord(claimJournalReaderRecord(this))
    const startup = setTimeout(() => {
      this.fail(journalSqlFailure.journalReaderStartTimeoutError())
      void this.close()
    }, journalSqlFailure.JOURNAL_READER_START_TIMEOUT_MS)
    void this.ready.promise.finally(() => clearTimeout(startup)).catch(() => {})
    // A hosted reader's release frees its relay budget; anything no caller takes frees it at once.
    this.worker.on('message', (reply: JournalSqlReaderReply, release?: () => void) => {
      if (reply.type === 'ready') {
        this.opening = false
        release?.()
        this.ready.resolve()
        // A hosted reader that moved in-process now has a thread id.
        this.recordRunning()
        if (this.pending.size === 0) {
          this.worker.unref()
        }
        this.notifyIdle()
        return
      }
      if (reply.creditWaitExpired) {
        this.admission.creditWaitExpired()
      }
      const pending = reply.id === undefined ? undefined : this.pending.get(reply.id)
      if (reply.snapshotMs !== undefined) {
        reportSlowReaderReply(
          reply,
          pending ? describeJournalReaderOperation(pending.operation).operation : undefined
        )
      }
      if (reply.id !== undefined) {
        this.deletePending(reply.id, false)
      }
      if (reply.type === 'failed') {
        release?.()
        const error = journalSqlFailure.restoreJournalSqlFailure(reply.error)
        pending?.reject(error)
        if (reply.id === undefined) {
          this.fail(error)
        }
      } else if (pending) {
        pending.resolve(reply, release)
      } else {
        release?.()
        if (reply.bytes !== undefined) {
          this.credit?.release(reply.bytes)
        }
      }
      // Let the collector request its next page before a long export can take this reader.
      if (reply.type === 'history-page') {
        queueMicrotask(() => this.notifyIdle())
      } else {
        this.notifyIdle()
      }
    })
    this.worker.on('error', (error) => this.fail(error))
    this.worker.once('exit', (code) => {
      this.workerExited = true
      if (!this.closing) {
        this.fail(new Error(`journal SQL reader exited (${code})`))
      }
      this.credit?.retire()
      this.exited.resolve()
    })
    // Startup can fail before a caller awaits readiness.
    void this.ready.promise.catch(() => {})
  }

  async prepareFork(
    input: JournalForkPreparationInput,
    release: () => void
  ): Promise<JournalSqlForkReader> {
    const operation = { kind: 'fork-prepare', input } as const
    const request = this.send(operation)
    const result = await request.result
    if (result.type !== 'fork-prepared') {
      throw new Error('fork reader returned no preparation')
    }
    const { chat } = describeJournalReaderOperation(operation)
    return new JournalSqlForkReader(this, request.id, release, chat)
  }

  async prepareConversion(sessionId: string): Promise<JournalSqlConversionReader | null> {
    this.conversions++
    const operation = { kind: 'conversion-prepare', sessionId } as const
    const request = this.send(operation)
    const release = () => {
      this.conversions--
      this.notifyIdle()
    }
    let handed = false
    try {
      const response = await request.result
      if (response.type !== 'prepared') {
        throw new Error('journal reader returned no prepared conversion')
      }
      if (!response.conversion) {
        return null
      }
      const { chat } = describeJournalReaderOperation(operation)
      handed = true
      return new JournalSqlConversionReader(response.conversion, this, request.id, release, chat)
    } finally {
      if (!handed) {
        release()
      }
    }
  }

  runsOn = (workers: readonly unknown[]): boolean => workers.includes(this.worker)
  /** `chat` names a reservation step's chat, which its operation doesn't carry. */
  request(operation: JournalSqlReaderOperation, options: ReaderSlotRequestOptions = {}) {
    return collectProviderHistory(this, operation, this.send(operation, options), options.signal)
  }

  private send(
    operation: JournalSqlReaderOperation,
    { signal, chat, onPosted }: ReaderSlotRequestOptions = {}
  ) {
    const id = ++this.nextId
    const closedError = this.closing
      ? new AgentSessionJournalError('journal_closed', 'journal SQL reader is closed')
      : this.failed
        ? (this.failure ?? new Error('journal SQL reader failed'))
        : signal?.aborted
          ? abortSignalReason(signal)
          : null
    if (closedError) {
      return { id, result: Promise.reject(closedError) }
    }
    this.worker.ref()
    const admits = journalReaderOperationAdmitted(operation)
    // A request rejected by slot failure or close leaves the admission queue at once.
    const settled = new AbortController()
    const admissionSignal = signal ? AbortSignal.any([signal, settled.signal]) : settled.signal
    const result = new Promise<JournalSqlReaderResult>((resolve, reject) => {
      let ticket: JournalReaderTicket | undefined
      let posted = false
      let abandoned = false
      const onAbort = () => {
        const entry = this.pending.get(id)
        if (!entry) {
          return
        }
        if (!posted) {
          entry.reject(abortSignalReason(signal!))
          this.deletePending(id)
        } else {
          // Keep pending/admission accounting until the worker replies, while releasing the caller now.
          abandoned = true
          reject(abortSignalReason(signal!))
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const done = (reply: JournalSqlReaderResult, release?: () => void) => {
        ticket?.consumed()
        release?.()
        this.credit?.release(reply.bytes ?? 0)
      }
      this.pending.set(id, {
        operation,
        chat,
        resolve: (reply, release) => {
          signal?.removeEventListener('abort', onAbort)
          ticket?.received(reply.bytes ?? 0)
          if (abandoned) {
            done(reply, release)
          } else {
            resolve(reply)
            // Credit returns once the awaiting caller has taken the reply.
            queueMicrotask(() => done(reply, release))
          }
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          ticket?.consumed()
          settled.abort(error)
          if (!abandoned) {
            reject(error)
          }
        }
      })
      this.recordRunning()
      // Once ready, an extra wait for cancellable reads would let a later fork go first.
      void waitForPromiseWithSignal(this.ready.promise, admits && this.opening ? signal : undefined)
        .then(() =>
          admits && this.pending.has(id) ? this.admission.admit(admissionSignal) : undefined
        )
        .then((granted) => {
          if (!this.pending.has(id)) {
            granted?.consumed()
            return
          }
          ticket = granted
          posted = true
          onPosted?.()
          this.worker.postMessage({ id, operation } satisfies JournalSqlReaderRequest)
        })
        .catch((error: unknown) => {
          ticket?.consumed()
          reject(error)
          this.deletePending(id)
        })
    })
    return { id, result }
  }

  close(): Promise<void> {
    releaseJournalReaderRecord(this)
    this.running.release()
    return (this.closing ??= Promise.resolve().then(async () => {
      const shouldRequestClose = !this.failed && !this.workerExited
      const error = new AgentSessionJournalError('journal_closed', 'journal SQL reader is closed')
      this.ready.reject(error)
      this.rejectPending(error)
      const closedGracefully = shouldRequestClose ? await this.closeWorker() : false
      if (!closedGracefully && !this.workerExited) {
        await this.worker.terminate()
      }
      await this.exited.promise
    }))
  }

  /** Bun checkpoints a database still open at exit, even a readonly one, holding the write lock. */
  private async closeWorker(): Promise<boolean> {
    this.credit?.close()
    let timedOut = false
    const deadline = Promise.withResolvers<void>()
    const timeout = setTimeout(() => {
      timedOut = true
      deadline.resolve()
    }, READER_CLOSE_TIMEOUT_MS)
    unrefTimer(timeout)
    this.worker.ref()
    try {
      this.worker.postMessage({ type: 'close' } satisfies JournalSqlReaderClose)
      await Promise.race([this.exited.promise, deadline.promise])
      return !timedOut || this.workerExited
    } catch {
      // The caller terminates it either way.
      return false
    } finally {
      clearTimeout(timeout)
    }
  }

  private fail(error: Error): void {
    if (this.closing || this.failed) {
      return
    }
    const wasOpening = this.opening
    this.failed = true
    this.failure ??= error
    this.ready.reject(error)
    this.rejectPending(error)
    this.onState?.({ error, wasOpening })
  }

  private notifyIdle(): void {
    if (!this.opening && !this.failed && !this.closing && this.pendingCount === 0) {
      this.onState?.()
    }
  }

  private rejectPending(error: Error): void {
    this.pending.forEach((pending) => {
      const { operation } = pending
      // The host unlinks these files on rejection. A terminating reader can still create them.
      if (
        operation.kind === 'point' &&
        (operation.request.operation.kind === 'continuation-transcript' ||
          operation.request.operation.kind === 'continuation-spill')
      ) {
        void this.exited.promise.then(() => pending.reject(error))
      } else {
        pending.reject(error)
      }
    })
    this.pending.clear()
    this.recordRunning()
  }

  private deletePending(id: number, notify = true): void {
    this.pending.delete(id)
    this.recordRunning()
    if (this.pending.size === 0) {
      this.worker.unref()
      if (notify) {
        this.notifyIdle()
      }
    }
  }

  private recordRunning = () =>
    this.running.update(this.pending, this.nextId, journalReaderThreadId(this.worker))
}
