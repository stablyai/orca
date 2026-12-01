import { withSidecarSnapshotQueue } from '../../filesystem/sidecar-snapshot-file'
import {
  writeWorktreeRemovalRecords,
  worktreeRemovalRecordsFile,
  type WorktreeRemovalRecord
} from './worktree-removal-records'

type DurableWaiter = {
  resolve: () => void
  reject: (error: unknown) => void
}

type QueuedRound = {
  admissions: Map<string, WorktreeRemovalRecord>
  durableWaiters: DurableWaiter[]
  bestEffortWaiters: (() => void)[]
}

const MISSING_DIRECTORY_ERROR = 'Could not start deletion. Reopen the workspace and try again.'

export class WorktreeRemovalCommitQueue {
  private directory: string | null = null
  private sessionEpoch = 0
  private tableRevision = 0
  private flushedRevision = -1
  private suppressDirtyTracking = false
  private nextRound: QueuedRound | null = null
  private activeFlush: Promise<void> | null = null

  constructor(
    private readonly snapshotRecords: (
      admissions: ReadonlyMap<string, WorktreeRemovalRecord>
    ) => WorktreeRemovalRecord[],
    private readonly commitAdmissions: (admissions: Iterable<WorktreeRemovalRecord>) => void
  ) {}

  markDirty(): void {
    if (!this.suppressDirtyTracking) {
      this.tableRevision += 1
    }
  }

  setDirectory(directory: string | null): void {
    const abandoned = this.nextRound
    this.sessionEpoch += 1
    this.directory = directory
    this.tableRevision = 0
    this.flushedRevision = -1
    this.nextRound = null
    this.activeFlush = null
    if (abandoned) {
      const error = new Error(MISSING_DIRECTORY_ERROR)
      for (const waiter of abandoned.durableWaiters) {
        waiter.reject(error)
      }
      for (const resolve of abandoned.bestEffortWaiters) {
        resolve()
      }
    }
  }

  async close(): Promise<void> {
    const directory = this.directory
    this.directory = null
    const epoch = this.sessionEpoch
    while (epoch === this.sessionEpoch && (this.activeFlush || this.nextRound)) {
      if (!this.activeFlush && this.nextRound && directory) {
        this.scheduleFlush(directory, epoch)
      }
      await this.activeFlush
    }
    if (directory) {
      await withSidecarSnapshotQueue(worktreeRemovalRecordsFile(directory), async () => {})
    }
  }

  enqueuePersist(): Promise<void> {
    if (!this.directory) {
      return Promise.resolve()
    }
    if (this.tableRevision <= this.flushedRevision && !this.activeFlush && !this.nextRound) {
      return Promise.resolve()
    }
    const directory = this.directory
    const epoch = this.sessionEpoch
    return new Promise<void>((resolve) => {
      this.ensureQueuedRound().bestEffortWaiters.push(resolve)
      this.scheduleFlush(directory, epoch)
    })
  }

  enqueueAdmission(record: WorktreeRemovalRecord): Promise<void> {
    if (!this.directory) {
      return Promise.reject(new Error(MISSING_DIRECTORY_ERROR))
    }
    const directory = this.directory
    const epoch = this.sessionEpoch
    return new Promise<void>((resolve, reject) => {
      const round = this.ensureQueuedRound()
      round.admissions.set(record.worktreeId, record)
      round.durableWaiters.push({ resolve, reject })
      this.scheduleFlush(directory, epoch)
    })
  }

  private ensureQueuedRound(): QueuedRound {
    if (!this.nextRound) {
      this.nextRound = {
        admissions: new Map(),
        durableWaiters: [],
        bestEffortWaiters: []
      }
    }
    return this.nextRound
  }

  private scheduleFlush(directory: string, epoch: number): void {
    if (this.activeFlush) {
      return
    }
    const flush = this.runFlushRound(directory, epoch).finally(() => {
      if (this.activeFlush === flush) {
        this.activeFlush = null
      }
      if (epoch === this.sessionEpoch && this.nextRound) {
        this.scheduleFlush(directory, epoch)
      }
    })
    this.activeFlush = flush
  }

  private async runFlushRound(directory: string, epoch: number): Promise<void> {
    const state: { batch: QueuedRound | null; capturedRevision: number } = {
      batch: null,
      capturedRevision: 0
    }
    try {
      await writeWorktreeRemovalRecords(
        directory,
        () => {
          if (epoch !== this.sessionEpoch || !this.nextRound) {
            return null
          }
          const batch = this.nextRound
          this.nextRound = null
          state.batch = batch
          if (batch.admissions.size === 0 && this.tableRevision <= this.flushedRevision) {
            return null
          }
          state.capturedRevision = this.tableRevision
          return this.snapshotRecords(batch.admissions)
        },
        () => {
          if (epoch !== this.sessionEpoch || !state.batch) {
            return
          }
          this.suppressDirtyTracking = true
          try {
            this.commitAdmissions(state.batch.admissions.values())
          } finally {
            this.suppressDirtyTracking = false
          }
          this.flushedRevision = Math.max(this.flushedRevision, state.capturedRevision)
        }
      )
    } catch (error) {
      if (state.batch) {
        if (state.batch.bestEffortWaiters.length > 0) {
          console.warn('[worktrees] failed to persist worktree removal records', error)
        }
        for (const waiter of state.batch.durableWaiters) {
          waiter.reject(error)
        }
        for (const resolve of state.batch.bestEffortWaiters) {
          resolve()
        }
      }
      return
    }
    if (state.batch) {
      if (epoch !== this.sessionEpoch) {
        const error = new Error(MISSING_DIRECTORY_ERROR)
        for (const waiter of state.batch.durableWaiters) {
          waiter.reject(error)
        }
      } else {
        for (const waiter of state.batch.durableWaiters) {
          waiter.resolve()
        }
      }
      for (const resolve of state.batch.bestEffortWaiters) {
        resolve()
      }
    }
  }
}
