import type {
  AsyncProfileStateAuthority,
  ProfileStateAuthority,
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
  createProfileStateWriter,
  createWorkerMaintenanceHandle,
  finishWorkerAuthorityClose,
  reopenProfileStateWorker,
  retireWorkerAuthorityToSync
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
  private writer: ProfileStateWriteWorkerClient | null
  private reopening: Promise<ProfileStateWriteWorkerClient> | undefined
  private stoppedRevision: number | undefined
  private stopping: Promise<void> | undefined
  private readonly idleStop: ProfileStateIdleWriterStop
  private inFlight = 0
  private readonly reopenPolicy = new ProfileStateWriterReopenPolicy()
  private stoppedFailure: Error | undefined
  private backups: ProfileStateBackupRotation
  private closing: Promise<void> | undefined

  constructor(
    private readonly initialization: ProfileStateWriterInitialization,
    private readonly options: ProfileStateWorkerAuthorityOptions = {}
  ) {
    this.idleStop = new ProfileStateIdleWriterStop({
      delay: () => this.options.writerIdleStopMs,
      maxDelay: () => this.options.writerIdleStopMaxMs,
      getWriter: () => this.writer,
      shouldSchedule: () => Boolean(this.closing || this.inFlight > 0),
      stop: (writer) => this.stopIdleWriter(writer)
    })
    this.writer = this.createWriter(initialization)
    this.backups = this.createBackups()
    this.idleStop.scheduleAfterReady()
  }

  get ready(): Promise<void> {
    return this.writer?.ready ?? Promise.resolve()
  }

  readSerializedState(): never {
    throw new Error('Live profile state requires its admitted startup snapshot')
  }

  assertWritable(): void {
    if (this.writer && !this.stopping && !this.reopening) {
      this.writer.assertWritable()
    } else if (this.stoppedFailure) {
      throw this.stoppedFailure
    } else if (this.closing) {
      throw closedProfileStateWriterError()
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
    return this.runVoid((writer) => writer.assertCurrentRevision())
  }

  writeSerializedDomains(
    ...args: Parameters<AsyncProfileStateAuthority['writeSerializedDomains']>
  ): Promise<void> {
    return this.runVoid((writer) => writer.writeSerializedDomains(...args))
  }

  writeSerializedAutomationRuns(
    ...args: Parameters<AsyncProfileStateAuthority['writeSerializedAutomationRuns']>
  ): Promise<void> {
    return this.runVoid((writer) => writer.writeSerializedAutomationRuns(...args))
  }

  writeAutomationRunsPatch(
    ...args: Parameters<AsyncProfileStateAuthority['writeAutomationRunsPatch']>
  ): Promise<void> {
    return this.runVoid((writer) => writer.writeAutomationRunsPatch(...args))
  }

  writeCompleteSerializedDomains(
    ...args: Parameters<AsyncProfileStateAuthority['writeCompleteSerializedDomains']>
  ): Promise<void> {
    return this.runVoid((writer) => writer.writeCompleteSerializedDomains(...args))
  }

  writeSerializedState(payload: Buffer): Promise<void> {
    return this.runVoid((writer) => writer.writeSerializedState(payload))
  }

  scheduleBackup(): void {
    if (!this.closing) {
      this.backups.schedule()
    }
  }

  drainBackups(cancel = false): Promise<void> {
    if (cancel) {
      // Only final and maintenance flushes cancel backups; their write must not wait out a backoff.
      this.reopenPolicy.bypassBackoffOnce()
      this.backups.stop()
    }
    return this.backups.drain()
  }

  close(options: { compactOnClose?: boolean } = {}): Promise<void> {
    this.idleStop.cancel()
    this.writer?.stopAdmission()
    this.closing ??= this.finishClose(options.compactOnClose !== false)
    return this.closing
  }

  async pauseForMaintenance(): Promise<ProfileStateMaintenance> {
    this.assertWritable()
    await this.close({ compactOnClose: false })
    const writer = this.writer
    const revision = writer ? writer.acknowledgedRevision : this.requireStoppedRevision()
    return createWorkerMaintenanceHandle({
      expectedWriter: writer,
      getWriter: () => this.writer,
      getStoppedFailure: () => this.stoppedFailure,
      resumeWriter: async () => {
        this.writer = this.createWriter({ ...this.initialization, revision }, true)
        this.backups = this.createBackups()
        this.closing = undefined
        this.idleStop.scheduleAfterReady()
        await this.writer.ready
        this.assertWritable()
        this.reopenPolicy.recordSuccess()
      },
      closeOnFailure: () => this.close({ compactOnClose: false })
    })
  }

  async quarantineDatabase(quarantineRoot?: string, reason?: string) {
    await this.close({ compactOnClose: false })
    const { databasePath, profileId } = this.initialization
    return quarantineProfileStateDatabase(databasePath, profileId, quarantineRoot, reason)
  }

  private currentState() {
    return { writer: this.writer, stoppedFailure: this.stoppedFailure, closing: this.closing }
  }

  private stoppedInit(): ProfileStateWriterInitialization {
    return { ...this.initialization, revision: this.requireStoppedRevision() }
  }

  retireToSyncAuthority(): Promise<ProfileStateAuthority> {
    this.idleStop.cancel()
    this.backups.stop()
    return retireWorkerAuthorityToSync({
      getInitialization: () => this.stoppedInit(),
      reopenPolicy: this.reopenPolicy,
      onFailure: this.options.onFailure,
      stopAndDrain: async () => {
        await Promise.allSettled([this.reopening, this.stopping, this.backups.drain()])
      },
      getState: () => this.currentState(),
      markRetired: () => {
        this.closing = Promise.resolve()
      },
      setTerminalFailure: (error) => {
        this.stoppedFailure ??= error
      }
    })
  }

  private finishClose(compactOnClose: boolean): Promise<void> {
    this.backups.stop()
    const closeWriter = () => this.writer?.close({ compactOnClose })
    // A stop already under way owns the writer; let it finish before deciding what is left to close.
    return finishWorkerAuthorityClose(
      () => this.backups.drain(),
      () => (this.stopping ? this.stopping.then(closeWriter) : closeWriter())
    )
  }

  private createBackups(): ProfileStateBackupRotation {
    const { databasePath, profileId } = this.initialization
    return new ProfileStateBackupRotation(databasePath, profileId, Date.now, (job, signal) =>
      runProfileStateBackupWorker(job, { workerPath: this.options.backupWorkerPath, signal })
    )
  }

  private runVoid(
    command: (writer: ProfileStateWriteWorkerClient) => Promise<unknown>
  ): Promise<void> {
    this.idleStop.cancel()
    this.inFlight += 1
    const writer = this.writer
    const result =
      writer && !this.stopping && !this.reopening ? command(writer) : this.reopen().then(command)
    return result
      .then(() => {})
      .finally(() => {
        this.inFlight -= 1
        this.idleStop.schedule()
      })
  }

  private reopen(): Promise<ProfileStateWriteWorkerClient> {
    return (this.reopening ??= this.doReopen().finally(() => {
      this.reopening = undefined
    }))
  }

  private async doReopen(): Promise<ProfileStateWriteWorkerClient> {
    await this.stopping
    return reopenProfileStateWorker({
      getInitialization: () => this.stoppedInit(),
      reopenPolicy: this.reopenPolicy,
      onFailure: this.options.onFailure,
      createWorker: (init) => this.createWriter(init, false),
      getState: () => this.currentState(),
      setWriter: (next) => {
        this.writer = next
      },
      recordIdleReopen: () => this.idleStop.recordReopen()
    })
  }

  private createWriter(
    initialization: ProfileStateWriterInitialization,
    reportInitializationFailure = false
  ): ProfileStateWriteWorkerClient {
    return createProfileStateWriter(
      initialization,
      this.options,
      reportInitializationFailure,
      (writer, error) => this.handleIndeterminateWriterFailure(writer, error)
    )
  }

  private trackStop(stopping: Promise<void> | undefined): void {
    if (stopping) {
      this.stopping = stopping.finally(() => (this.stopping = undefined))
    }
  }

  private handleIndeterminateWriterFailure(
    writer: ProfileStateWriteWorkerClient,
    error: Error
  ): void {
    // An idle close has no write in flight; closeIdleProfileStateWriter will clear writer for reopen.
    if (this.stopping) {
      return
    }
    this.trackStop(
      closeIndeterminateProfileStateWriter(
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
    )
  }

  private stopIdleWriter(writer: ProfileStateWriteWorkerClient): void {
    this.trackStop(
      this.idleStop.close(
        writer,
        () => this.writer === writer && !this.closing && this.inFlight === 0 && !this.stopping,
        (revision) => {
          if (this.writer === writer) {
            this.writer = null
            this.stoppedRevision = revision
            this.idleStop.recordIdleStop()
          }
        }
      )
    )
  }

  private requireStoppedRevision(): number {
    if (this.stoppedRevision === undefined) {
      throw new Error('Profile state writer stopped without an acknowledged revision')
    }
    return this.stoppedRevision
  }
}
