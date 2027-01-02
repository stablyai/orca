import { JournalSqlSessionCommits } from './writing/journal-sql-session-commits'
import type { Worker } from 'node:worker_threads'
import type {
  JournalSqlRequest,
  JournalSqlResponse,
  JournalSqlTiming
} from './sql-writer/journal-sql-protocol'
import { JournalSqlWriterStallReport } from './sql-writer/journal-sql-writer-stall-report'
import { createJournalSqlWriteVolumeReport } from './sql-writer/journal-sql-write-volume-report'
import type { JournalWriterCommand } from './writing/journal-writer-command'
import type { JournalWriterCommit } from './writing/journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from './journal-writer-effects'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from './journal-sql-maintenance'
import type { JournalSqlStoredRecords } from './chat-reads/journal-sql-database-read'
import { loadJournalRolloutConfig } from './store/journal-rollout-flag'
import { restoreJournalSqlFailure } from './journal-sql-failure'
import { isSqliteCorruptionCode, isSqliteReadOnly } from '../../sqlite/sqlite-read-failure'
import { recordChatWriterReplacedReadOnly } from '../../telemetry/open-performance-summary'
import * as ownerHolds from './sql-writer/journal-sql-owner-holds'
import * as ownerWorker from './sql-writer/journal-sql-owner-worker'

export type JournalSqlOwnerOptions = ownerHolds.JournalSqlOwnerOptions
export { JournalIndeterminateWriteError } from './sql-writer/journal-sql-owner-worker'

/** A lost acknowledgement never authorizes replay; close waits for the owned worker's observed exit. */
export class JournalSqlOwner {
  private readonly sessionCommits = new JournalSqlSessionCommits((command) => this.request(command))
  onSessionCommit = this.sessionCommits.subscribe
  private readonly rollout: ownerWorker.JournalSqlRolloutState
  private deferredIndexesStarted = false
  private activeWorker: ownerWorker.JournalSqlWorkerHandle | undefined
  private workerReadySettled = false
  private workerReadOnly = false
  private readonly initialOpened = Promise.withResolvers<boolean>()
  private hasOpened = false
  private readonly holds = new ownerHolds.JournalSqlOwnerHolds()
  private readonly idle: ownerHolds.JournalSqlOwnerIdleController
  private mutationSeq = 0
  private readonly pending = new Map<number, ownerWorker.PendingJournalSqlRequest>()
  private nextId = 0
  private failure: Error | undefined
  /** Chat handles with an unanswered write; they stay refused until the chat is opened again. */
  private readonly unansweredHandles = new Set<string>()
  private closing = false
  private recordInstallationRequired = false
  private recordInstallation: Promise<JournalSqlStoredRecords> | undefined
  private closed: Promise<void> | undefined
  isBusy: () => boolean = () => false
  onFault: (error: Error) => void = () => {}
  /** Each mid-run change of compressed tool-output writes, after the writer has it. */
  onStoredOutputWrites: (enabled: boolean) => void = () => {}
  private readonly stalls = new JournalSqlWriterStallReport()
  private readonly writeVolume = createJournalSqlWriteVolumeReport()
  /** Every acknowledged request's round trip, for benchmarks. */
  onTiming: ((roundTripMs: number, timing: JournalSqlTiming | undefined) => void) | undefined
  /** Every settled writer command (`null` on worker failure/reset) so read caches drop stale chats. */
  onMutationSettled: ((command: JournalSqlRequest['command'] | null) => void) | undefined

  /** Monotonic counter incremented on mutating commands so background maintenance can skip no-op ticks while idle. */
  get mutationGeneration(): number {
    return this.mutationSeq
  }

  /** Whether a writer worker thread is currently alive. */
  get isWorkerActive(): boolean {
    return this.activeWorker !== undefined
  }

  /** After the saved kill switch loads, so it applies from the launch's first write. */
  static async start(
    filename: string,
    stateDirectory: string,
    workerPath?: string,
    options?: ownerHolds.JournalSqlOwnerOptions
  ): Promise<JournalSqlOwner> {
    await loadJournalRolloutConfig()
    return new JournalSqlOwner(filename, stateDirectory, workerPath, options)
  }

  constructor(
    private readonly filename: string,
    private readonly stateDirectory: string,
    private readonly workerPath = ownerWorker.defaultJournalSqlWorkerPath(__dirname),
    options?: ownerHolds.JournalSqlOwnerOptions
  ) {
    this.idle = new ownerHolds.JournalSqlOwnerIdleController(
      options?.idleStopMs ?? ownerHolds.JOURNAL_SQL_WRITER_IDLE_STOP_MS,
      {
        isBusy: () => this.isBusy(),
        canStop: () =>
          this.hasOpened &&
          Boolean(this.activeWorker) &&
          !this.closing &&
          !this.failure &&
          this.pending.size === 0 &&
          !this.recordInstallationRequired &&
          !this.holds.active,
        currentWorker: () => this.activeWorker,
        sendClose: (worker) => this.sendToWorker(worker, { type: 'close' }),
        onCloseError: (worker, exited, error) => this.replaceAfterFailedStop(worker, exited, error)
      }
    )
    this.rollout = ownerWorker.startJournalSqlRolloutWatches({
      postControl: (command) => this.postControl(command),
      onStoredOutputWrites: (enabled) => this.onStoredOutputWrites(enabled)
    })
    this.spawnWorker()
  }

  private async replaceAfterFailedStop(worker: Worker, exited: Promise<void>, error: unknown) {
    if (this.activeWorker?.worker === worker) {
      this.failWorker(error instanceof Error ? error : new Error(String(error)))
    }
    await ownerWorker.terminateJournalSqlWorker(worker, exited)
  }

  /** An unfinished chat copy keeps its files only through this writer, so it is not replaced then.
   *  Unanswered requests fail and are never replayed; the next one starts a writer once this one exits. */
  private failWorker(error: Error, unanswered?: JournalSqlRequest['command']): void {
    const handle = this.activeWorker
    const commands = [...this.pending.values()].map((entry) => entry.command)
    const lost = ownerWorker.journalHandlesLeftUnanswered(
      unanswered ? [unanswered, ...commands] : commands
    )
    if (
      !handle ||
      !this.hasOpened ||
      this.closing ||
      this.failure ||
      !lost ||
      this.holds.active ||
      isSqliteCorruptionCode(error) ||
      ownerWorker.isPermanentJournalOpenFailure(error)
    ) {
      this.fault(error)
      return
    }
    lost.forEach((ownerToken) => this.unansweredHandles.add(ownerToken))
    console.warn('[agent-session-journal] replacing the chat writer after a failure', error)
    this.onMutationSettled?.(null)
    this.activeWorker = undefined
    this.workerReadySettled = false
    this.idle.releaseFailedReopen(handle, error)
    ownerWorker.rejectPendingJournalSqlRequests(this.pending, error)
    void handle.worker.terminate().catch(() => undefined)
  }

  opened(): Promise<boolean> {
    return this.initialOpened.promise
  }

  get recordsPending(): boolean {
    return this.recordInstallationRequired
  }

  installRecords(): Promise<JournalSqlStoredRecords> {
    this.recordInstallationRequired = true
    return this.finishRecordInstallation()
  }

  private finishRecordInstallation(): Promise<JournalSqlStoredRecords> {
    this.recordInstallation ??= ownerWorker.installJournalSqlRecords(
      (cmd) => this.request(cmd),
      () => this.recordsInstalled(),
      () => (this.recordInstallation = undefined)
    )
    return this.recordInstallation
  }

  private recordsInstalled(): void {
    this.recordInstallationRequired = false
    this.idle.schedule()
  }

  async write(command: JournalWriterCommand): Promise<JournalWriterCommit> {
    if (this.unansweredHandles.has(command.target.ownerToken)) {
      throw new ownerWorker.JournalIndeterminateWriteError(
        'an earlier write of this open chat was not answered'
      )
    }
    return this.sessionCommits.write(command)
  }

  async effects(effects: readonly JournalWriterEffect[]): Promise<JournalWriterEffectResult[]> {
    return ownerWorker.extractEffectsResponse(await this.request({ type: 'effects', effects }))
  }

  maintain(operation: JournalSqlMaintenance): Promise<JournalSqlMaintenanceResult> {
    return this.sessionCommits.maintain(operation)
  }

  /** Lift a chat's writes already queued as bulk once it starts sending. */
  promote(sessionId: string): void {
    this.postControl({ type: 'promote', sessionId })
  }

  /** Admit deferred index builds once the host reaches its serving milestone. */
  startDeferredIndexes(): void {
    this.deferredIndexesStarted = true
    this.postControl({ type: 'start-deferred-indexes' })
  }

  close(): Promise<void> {
    this.idle.clear()
    this.rollout.stop()
    this.closed ??= this.finishClose().catch((error: unknown) => {
      this.closed = undefined
      throw error
    })
    return this.closed
  }

  private postControl(command: JournalSqlRequest['command']): void {
    const worker = this.activeWorker?.worker
    if (!this.failure && !this.closing && worker && !this.idle.isStoppingWorker(worker)) {
      worker.postMessage({ id: 0, command })
    }
  }

  private spawnWorker(): ownerWorker.JournalSqlWorkerHandle {
    this.workerReadySettled = false
    this.workerReadOnly = false
    this.holds.reset()
    const tracked = (worker: Worker) => this.activeWorker?.worker === worker
    this.activeWorker = ownerWorker.spawnJournalSqlWorker({
      workerPath: this.workerPath,
      filename: this.filename,
      stateDirectory: this.stateDirectory,
      storedOutputWrites: this.rollout.storedOutputWrites,
      textTailWrites: this.rollout.textTailWrites,
      measureWriteVolume: this.writeVolume !== undefined,
      initialized: this.hasOpened,
      onMessage: (worker, ready, response) =>
        tracked(worker) && this.receive(worker, ready, response),
      onError: (worker, error) =>
        tracked(worker) && !this.releaseFailedReopen(worker, error) && this.failWorker(error),
      onExit: (worker, code) => this.handleWorkerExit(worker, code)
    })
    return this.activeWorker
  }

  private takeFailedReopenHandle(worker: Worker): ownerWorker.JournalSqlWorkerHandle | undefined {
    if (
      !this.hasOpened ||
      this.workerReadySettled ||
      this.closing ||
      this.failure ||
      this.activeWorker?.worker !== worker
    ) {
      return undefined
    }
    const handle = this.activeWorker
    this.activeWorker = undefined
    return handle
  }

  private releaseFailedReopen(worker: Worker, error: Error): boolean {
    const handle = this.takeFailedReopenHandle(worker)
    if (!handle) {
      return false
    }
    this.idle.releaseFailedReopen(handle, error)
    return true
  }

  private handleWorkerExit(worker: Worker, code: number): void {
    const wasStopping = this.idle.consumeStoppingWorker(worker)
    const failedReopen = this.takeFailedReopenHandle(worker)
    if (failedReopen) {
      failedReopen.ready.reject(ownerWorker.journalWriterExitedError(code))
      this.writeVolume?.flush()
      return
    }
    const exitedHandle = this.activeWorker?.worker === worker ? this.activeWorker : undefined
    const idleStopped = wasStopping && this.pending.size === 0 && code === 0
    if (exitedHandle && !this.closing && !idleStopped) {
      this.writeVolume?.flush()
      this.failWorker(ownerWorker.journalWriterExitedError(code))
      if (!this.failure) {
        return
      }
    }
    if (exitedHandle) {
      this.activeWorker = undefined
      this.workerReadySettled = false
    }
    // A writer that was already replaced has nothing left to report.
    if (!exitedHandle || (idleStopped && !this.closing)) {
      this.writeVolume?.flush()
      return
    }
    this.idle.clear()
    this.rollout.stop()
    this.writeVolume?.flush()
    if (!this.closing || this.pending.size > 0) {
      const error = ownerWorker.journalWriterExitedError(code)
      exitedHandle?.ready.reject(error)
      this.fault(error)
    } else {
      exitedHandle?.ready.reject(new Error('journal SQL owner is closing'))
    }
  }

  private request(command: JournalSqlRequest['command']): Promise<JournalSqlResponse> {
    this.idle.clear()
    if (
      !this.recordInstallationRequired &&
      !this.closing &&
      !this.failure &&
      !this.idle.inFlight &&
      this.activeWorker &&
      this.workerReadySettled
    ) {
      return this.sendToWorker(this.activeWorker.worker, command)
    }
    return this.requestAfterReady(command)
  }

  private async requestAfterReady(
    command: JournalSqlRequest['command']
  ): Promise<JournalSqlResponse> {
    // A failed startup write preserves readers; every later writer request retries its prerequisite.
    if (this.recordInstallationRequired && ownerHolds.needsRecordInstallationBefore(command)) {
      await this.finishRecordInstallation()
    }
    while (true) {
      if (this.closing) {
        throw new Error('journal SQL owner is closing')
      }
      if (this.failure) {
        throw this.failure
      }
      if (this.idle.inFlight) {
        await this.idle.inFlight
        continue
      }
      const handle = this.activeWorker ?? this.spawnWorker()
      if (!this.workerReadySettled) {
        await handle.ready.promise
        continue
      }
      return this.sendToWorker(handle.worker, command)
    }
  }

  private sendToWorker(
    worker: Worker,
    command: JournalSqlRequest['command']
  ): Promise<JournalSqlResponse> {
    if (ownerHolds.isJournalSqlMutatingCommand(command)) {
      this.mutationSeq += 1
    }
    return ownerWorker.sendJournalSqlWorkerRequest(
      worker,
      ++this.nextId,
      command,
      this.pending,
      () => this.idle.schedule()
    )
  }

  private async finishClose(): Promise<void> {
    this.closing = true
    this.idle.clear()
    this.writeVolume?.flush()
    if (this.idle.inFlight) {
      await this.idle.inFlight
    }
    if (this.activeWorker) {
      await ownerWorker.closeJournalSqlWorker(
        this.activeWorker,
        this.failure !== undefined,
        (worker) => this.sendToWorker(worker, { type: 'close' }),
        (error) => this.fault(error)
      )
    }
  }

  private receive(
    worker: Worker,
    ready: PromiseWithResolvers<boolean>,
    response: JournalSqlResponse
  ): void {
    if (response.type === 'ready') {
      this.hasOpened = true
      if (this.activeWorker?.worker === worker) {
        this.workerReadySettled = true
        this.workerReadOnly = response.readOnly
      }
      ready.resolve(response.readOnly)
      this.initialOpened.resolve(response.readOnly)
      if (this.deferredIndexesStarted && !response.readOnly) {
        this.postControl({ type: 'start-deferred-indexes' })
      }
      this.idle.schedule()
      return
    }
    if (response.type === 'failed' && !this.workerReadySettled) {
      const cause = restoreJournalSqlFailure(response.error)
      if (
        !ownerWorker.isPermanentJournalOpenFailure(cause) &&
        this.releaseFailedReopen(worker, cause)
      ) {
        return
      }
    }
    ownerWorker.settleJournalSqlResponse(response, this.pending, {
      stalls: this.stalls,
      writeVolume: this.writeVolume,
      onTiming: this.onTiming,
      onComplete: (command, settled) => {
        this.holds.recordCompletion(command, settled)
        this.onMutationSettled?.(command)
      },
      onFailed: (command) => this.onMutationSettled?.(command),
      onFail: (cause, unanswered) => this.failWorker(cause, unanswered),
      onIdle: () => this.idle.schedule()
    })
    if (
      response.type === 'failed' &&
      !this.closing &&
      !this.failure &&
      this.activeWorker?.worker === worker &&
      this.workerReadySettled &&
      !this.workerReadOnly &&
      isSqliteReadOnly(response.error) &&
      this.idle.retire()
    ) {
      recordChatWriterReplacedReadOnly()
    }
  }

  fault(error: Error): void {
    if (this.failure) {
      return
    }
    this.onMutationSettled?.(null)
    this.idle.clear()
    this.failure = error
    this.initialOpened.reject(error)
    this.activeWorker?.ready.reject(error)
    ownerWorker.rejectPendingJournalSqlRequests(this.pending, error)
    this.onFault(error)
  }
}
