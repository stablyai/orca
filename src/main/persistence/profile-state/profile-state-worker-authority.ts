import type {
  AsyncProfileStateAuthority,
  ProfileStateMaintenance
} from '../loading-store/profile-writing/profile-state-authority'
import { ProfileStateBackupRotation } from './backup/profile-state-backup-rotation'
import { runProfileStateBackupWorker } from './backup/profile-state-backup-worker'
import { quarantineProfileStateDatabase } from './recovery/profile-state-database-quarantine'
import type { ProfileStateWriteWorkerClient } from './writer/profile-state-writer-worker-client'
import {
  closedProfileStateWriterError,
  ProfileStateWriterError
} from './writer/profile-state-writer-errors'
import type { ProfileStateWriterInitialization } from './writer/profile-state-writer-protocol'
import {
  closeIndeterminateProfileStateWriter,
  createProfileStateWriter
} from './writer/profile-state-writer-failure-recovery'
import { ProfileStateIdleWriterStop } from './writer/profile-state-idle-writer-stop'
import {
  ProfileStateWriterReopenPolicy,
  reportTerminalReopenFailure
} from './writer/profile-state-writer-reopen-policy'

export type ProfileStateWorkerAuthorityOptions = {
  workerPath?: string
  backupWorkerPath?: string
  onFailure?: (error: Error) => void
  onSaveDelayChanged?: (delayed: boolean) => void
  /** Close the writer thread after this long without a command; the next one reopens it (~22 ms). */
  writerIdleStopMs?: number
  /** Upper bound when repeated short reopens adaptively extend the idle stop delay. */
  writerIdleStopMaxMs?: number
}

/** Main owns backup scheduling; the worker owns every live SQL command while it runs. */
export class ProfileStateWorkerAuthority implements AsyncProfileStateAuthority {
  readonly asynchronous = true
  private writer: ProfileStateWriteWorkerClient | null = null
  private stoppedRevision: number | undefined
  private stopping: Promise<void> | undefined
  private readonly idleStop: ProfileStateIdleWriterStop
  private readonly inFlight = new Set<Promise<unknown>>()
  private readonly reopenPolicy: ProfileStateWriterReopenPolicy
  private stoppedFailure: Error | undefined
  private backups: ProfileStateBackupRotation
  private closing: Promise<void> | undefined

  constructor(
    private readonly initialization: ProfileStateWriterInitialization,
    private readonly options: ProfileStateWorkerAuthorityOptions = {}
  ) {
    this.reopenPolicy = new ProfileStateWriterReopenPolicy(Date.now, options.onSaveDelayChanged)
    this.idleStop = new ProfileStateIdleWriterStop({
      delay: () => this.options.writerIdleStopMs,
      maxDelay: () => this.options.writerIdleStopMaxMs,
      getWriter: () => this.writer,
      shouldSchedule: () => Boolean(this.closing || this.inFlight.size > 0),
      stop: (writer) => this.stopIdleWriter(writer)
    })
    this.backups = this.createBackups()
  }

  get ready(): Promise<void> {
    return this.writer?.ready ?? Promise.resolve()
  }

  readSerializedState(): never {
    throw new Error('Live profile state requires its admitted startup snapshot')
  }

  assertWritable(): void {
    if (this.stoppedFailure) {
      throw this.stoppedFailure
    } else if (this.closing) {
      throw closedProfileStateWriterError()
    } else if (!this.stopping) {
      this.writer?.assertWritable()
    }
  }

  async abort(): Promise<void> {
    this.idleStop.cancel()
    // Set before waiting so neither this abort's fault nor a retirement under way is recovered by a reopen.
    this.stoppedFailure ??= new ProfileStateWriterError(
      'profile-state-writer-aborted',
      'Profile state writer was aborted',
      'known-failure'
    )
    if (this.stopping) {
      await this.stopping
    }
    if (this.writer) {
      return this.writer.abort()
    }
  }

  assertCurrentRevision(): Promise<void> {
    return this.run((writer) => writer.assertCurrentRevision()).then(() => {})
  }

  writeSerializedDomains(
    ...args: Parameters<AsyncProfileStateAuthority['writeSerializedDomains']>
  ): Promise<void> {
    return this.run((writer) => writer.writeSerializedDomains(...args)).then(() => {})
  }

  writeSerializedAutomationRuns(
    ...args: Parameters<AsyncProfileStateAuthority['writeSerializedAutomationRuns']>
  ): Promise<void> {
    return this.run((writer) => writer.writeSerializedAutomationRuns(...args)).then(() => {})
  }

  writeAutomationRunsPatch(
    ...args: Parameters<AsyncProfileStateAuthority['writeAutomationRunsPatch']>
  ): Promise<void> {
    return this.run((writer) => writer.writeAutomationRunsPatch(...args)).then(() => {})
  }

  writeCompleteSerializedDomains(
    ...args: Parameters<AsyncProfileStateAuthority['writeCompleteSerializedDomains']>
  ): Promise<void> {
    return this.run((writer) => writer.writeCompleteSerializedDomains(...args)).then(() => {})
  }

  writeSerializedState(payload: Buffer): Promise<void> {
    return this.run((writer) => writer.writeSerializedState(payload)).then(() => {})
  }

  scheduleBackup(): void {
    if (!this.closing) {
      this.backups.schedule()
    }
  }

  drainBackups(cancel = false): Promise<void> {
    if (cancel) {
      // Only final and maintenance flushes cancel backups; their write must not wait out a backoff.
      this.idleStop.cancel()
      this.reopenPolicy.bypassBackoffOnce()
      this.backups.stop()
    }
    return this.backups.drain()
  }

  close(options: { compactOnClose?: boolean } = {}): Promise<void> {
    this.idleStop.cancel()
    this.closing ??= this.finishClose(options.compactOnClose !== false)
    return this.closing
  }

  async pauseForMaintenance(): Promise<ProfileStateMaintenance> {
    this.assertWritable()
    await this.close({ compactOnClose: false })
    const writer = this.writer
    const revision = writer ? writer.acknowledgedRevision : this.lastRevision
    let consumed = false
    return {
      resume: async () => {
        if (consumed || this.writer !== writer) {
          throw new Error('Profile maintenance resume has already been consumed')
        }
        if (this.stoppedFailure) {
          throw this.stoppedFailure
        }
        consumed = true
        this.writer = this.createWriter({ ...this.initialization, revision }, true)
        this.backups = this.createBackups()
        this.closing = undefined
        this.idleStop.scheduleAfterReady()
        try {
          await this.writer.ready
          this.assertWritable()
          this.reopenPolicy.recordSuccess()
        } catch (error) {
          await this.close({ compactOnClose: false })
          throw error
        }
      }
    }
  }

  async quarantineDatabase(quarantineRoot?: string, reason?: string) {
    await this.close({ compactOnClose: false })
    return quarantineProfileStateDatabase(
      this.initialization.databasePath,
      this.initialization.profileId,
      quarantineRoot,
      reason
    )
  }

  private async finishClose(compactOnClose: boolean): Promise<void> {
    this.backups.stop()
    // Include commands already admitted while the writer was starting or retiring.
    await Promise.allSettled(this.inFlight)
    // A stop already under way owns the writer; let it finish before deciding what is left to close.
    const writerClosed = this.stopping
      ? this.stopping.then(() => this.writer?.close({ compactOnClose }))
      : this.writer?.close({ compactOnClose })
    const settled = await Promise.allSettled([this.backups.drain(), writerClosed])
    for (const result of settled) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  }

  private createBackups(): ProfileStateBackupRotation {
    return new ProfileStateBackupRotation(
      this.initialization.databasePath,
      this.initialization.profileId,
      Date.now,
      (job, signal) =>
        runProfileStateBackupWorker(job, { workerPath: this.options.backupWorkerPath, signal })
    )
  }

  private run<T>(command: (writer: ProfileStateWriteWorkerClient) => Promise<T>): Promise<T> {
    if (this.closing) {
      return Promise.reject(closedProfileStateWriterError())
    }
    this.idleStop.cancel()
    const writer = this.writer
    const result = writer && !this.stopping ? command(writer) : this.reopen().then(command)
    this.inFlight.add(result)
    return result.finally(() => {
      this.inFlight.delete(result)
      this.idleStop.schedule()
    })
  }

  private async reopen(): Promise<ProfileStateWriteWorkerClient> {
    await this.stopping
    if (this.writer) {
      await this.writer.ready
      return this.writer
    }
    if (this.stoppedFailure) {
      throw this.stoppedFailure
    }
    this.reopenPolicy.admit()
    const writer = this.createWriter({ ...this.initialization, revision: this.lastRevision }, false)
    this.writer = writer
    if (this.stoppedRevision !== undefined) {
      this.reopenPolicy.recordAttempt()
    }
    try {
      await writer.ready
    } catch (error) {
      this.forgetFailedReopen(writer, error)
      throw error
    }
    this.reopenPolicy.recordSuccess()
    this.idleStop.recordReopen()
    return writer
  }

  private forgetFailedReopen(writer: ProfileStateWriteWorkerClient, error: unknown): void {
    if (this.writer !== writer) {
      return
    }
    if (!this.reopenPolicy.recordFailure(error, this.stoppedRevision === undefined)) {
      // Keep the faulted connection for close and reject future edits before notifying listeners.
      this.stoppedFailure = error instanceof Error ? error : new Error(String(error))
      reportTerminalReopenFailure(this.options.onFailure, this.reopenPolicy.terminalFailure(error))
      return
    }
    this.writer = null
    this.stopping = writer.abort().finally(() => (this.stopping = undefined))
  }

  private createWriter(
    initialization: ProfileStateWriterInitialization,
    reportInitializationFailure = false
  ): ProfileStateWriteWorkerClient {
    return createProfileStateWriter(
      initialization,
      reportInitializationFailure
        ? this.options
        : { ...this.options, onSlowInitialization: () => this.reopenPolicy.recordSlowStart() },
      reportInitializationFailure,
      (writer, error) => this.handleIndeterminateWriterFailure(writer, error)
    )
  }

  private handleIndeterminateWriterFailure(
    writer: ProfileStateWriteWorkerClient,
    error: Error
  ): void {
    // An idle close has no write in flight; closeIdleProfileStateWriter will clear writer for reopen.
    if (this.stopping) {
      return
    }
    const stopping = closeIndeterminateProfileStateWriter(
      writer,
      () => this.writer === writer && !this.stopping && !this.closing && !this.stoppedFailure,
      (revision) => {
        if (this.writer !== writer || this.closing || this.stoppedFailure) {
          return false
        }
        this.writer = null
        this.stoppedRevision = revision
        this.reopenPolicy.recoverFrom(error)
        return true
      },
      () => reportTerminalReopenFailure(this.options.onFailure, error)
    )
    if (stopping) {
      this.stopping = stopping.finally(() => (this.stopping = undefined))
    }
  }

  private stopIdleWriter(writer: ProfileStateWriteWorkerClient): void {
    const stopping = this.idleStop.close(
      writer,
      () => this.writer === writer && !this.closing && this.inFlight.size === 0 && !this.stopping,
      (revision) => {
        if (this.writer === writer) {
          this.writer = null
          this.stoppedRevision = revision
          this.idleStop.recordIdleStop()
        }
      }
    )
    if (stopping) {
      this.stopping = stopping.finally(() => (this.stopping = undefined))
    }
  }

  private get lastRevision(): number {
    return this.stoppedRevision ?? this.initialization.revision
  }
}
