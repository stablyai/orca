import type Database from '../../../sqlite/sync-database'
import type { WorkerRequestTransport } from '../../../worker-threads/worker-thread-transport'
import {
  JOURNAL_CHECKPOINT_FRAMES,
  JournalCheckpointWorkerController,
  journalCheckpointWarning,
  journalWalNeedsCheckpoint
} from './journal-checkpoint-worker-thread'
import type { JournalWalWriterRelief } from './journal-wal-writer-relief'

// SQLite's default while no worker is answering; a higher backstop while the worker handles checkpoints.
const WRITER_ALONE_FRAMES = 1000
const WRITER_BACKSTOP_FRAMES = 10_000

/** The writer measures and truncates oversized WALs; a worker thread runs PASSIVE checkpoints beside it. */
export class JournalCheckpointOwner {
  private readonly workers: JournalCheckpointWorkerController
  private writerCheckpoints: boolean | undefined
  private stopped = false
  private closing = false
  /** WAL frames since the last reset; the writer reports it beside each commit. */
  log = 0
  private checkpointed = 0
  private unknown = true
  private frames: ReturnType<Database.Database['prepare']> | undefined
  private readonly warn = journalCheckpointWarning()
  private closePromise: Promise<void> | undefined

  constructor(
    private readonly writer: Database.Database,
    filename: string,
    private readonly options: {
      factory?: () => WorkerRequestTransport
      restartDelayMs?: number
      stallMs?: number
      writerFallbackStallMs?: number
      idleTeardownMs?: number
      /** The SQL writer thread's own non-blocking truncate and size check; without it the owner only measures. */
      relief?: JournalWalWriterRelief
    } = {}
  ) {
    this.workers = new JournalCheckpointWorkerController(filename, {
      factory: options.factory,
      restartDelayMs: options.restartDelayMs,
      stallMs: options.stallMs,
      writerFallbackStallMs: options.writerFallbackStallMs,
      idleTeardownMs: options.idleTeardownMs,
      onWarn: this.warn,
      onStateChange: () => this.syncWriterCheckpoints(),
      canRetireIdle: () => {
        // Measuring runs a NOOP checkpoint, which an open transaction on the writer must not see.
        if (this.writer.isTransaction) {
          return false
        }
        this.measure()
        return !this.needsCheckpoint()
      },
      onChecked: () => {
        this.syncWriterCheckpoints()
        if (
          !this.stopped &&
          !this.closing &&
          !this.writer.isTransaction &&
          this.options.relief?.oversized()
        ) {
          this.measure()
          this.truncateIfOversized()
        }
      }
    })
    try {
      const version = String(writer.prepare('SELECT sqlite_version() AS version').get()?.version)
      const [major = 0, minor = 0] = version.split('.').map(Number)
      if (major < 3 || (major === 3 && minor < 51)) {
        // Older SQLite treats NOOP as PASSIVE, so measuring would checkpoint on the writer each commit.
        this.stopped = true
        this.warn(new Error(`SQLite ${version} lacks NOOP checkpoints`))
        return
      }
      this.frames = writer.prepare('PRAGMA wal_checkpoint(NOOP)')
      this.measure()
      this.syncWriterCheckpoints()
      // Only spawn eagerly when a prior run left behind a checkpointable WAL backlog.
      if (this.needsCheckpoint()) {
        this.workers.spawn()
      }
    } catch (error) {
      this.stopped = true
      this.warn(error)
    }
  }

  oversized(): boolean {
    return this.options.relief?.oversized() === true
  }

  /** Also called in finally after rollback or partially successful autocommit maintenance. */
  afterCommit(): void {
    if (this.stopped || this.closing || this.writer.isTransaction) {
      return
    }
    this.measure()
    // In a WAL file past its size limit even a few new frames must reach disk.
    if (this.needsCheckpoint()) {
      this.workers.ask(false)
    }
    this.truncateIfOversized()
    this.syncWriterCheckpoints()
  }

  close(): Promise<void> {
    this.closePromise ??= this.finishClose().catch((error: unknown) => {
      this.closePromise = undefined
      throw error
    })
    return this.closePromise
  }

  /** The writer checkpoints at 1000 frames when alone, or at the 10,000-frame backstop while a worker runs. */
  private syncWriterCheckpoints(): void {
    const alone =
      this.stopped ||
      this.workers.isSpawnFailed() ||
      this.unknown ||
      this.workers.writerFallbackStalled()
    if (this.writerCheckpoints === alone || this.closing) {
      return
    }
    try {
      this.writer.pragma(
        `wal_autocheckpoint = ${alone ? WRITER_ALONE_FRAMES : WRITER_BACKSTOP_FRAMES}`
      )
      this.writerCheckpoints = alone
    } catch (error) {
      this.warn(error)
    }
  }

  private needsCheckpoint(): boolean {
    return journalWalNeedsCheckpoint(
      this.log,
      this.checkpointed,
      () => this.options.relief?.oversized() === true
    )
  }

  private truncateIfOversized(): void {
    if (this.stopped || this.closing || this.writer.isTransaction) {
      return
    }
    const { relief } = this.options
    if (
      !relief?.oversized() ||
      this.unknown ||
      this.log - this.checkpointed > JOURNAL_CHECKPOINT_FRAMES
    ) {
      return
    }
    try {
      relief.truncate()
    } catch (error) {
      this.warn(error)
    }
    this.measure()
  }

  private measure(): void {
    try {
      const state = this.frames!.get()
      if (!Number.isSafeInteger(state?.log) || !Number.isSafeInteger(state?.checkpointed)) {
        this.unknown = true
        return
      }
      // busy=-1 means SQLite returned -1,-1 when a lock blocked the read; keep the last known frames.
      if (Number(state!.log) < 0) {
        return
      }
      this.log = Number(state!.log)
      this.checkpointed = Number(state!.checkpointed)
      this.unknown = false
    } catch {
      this.unknown = true
    }
  }

  private async finishClose(): Promise<void> {
    this.closing = true
    this.stopped = true
    await this.workers.close()
  }
}
