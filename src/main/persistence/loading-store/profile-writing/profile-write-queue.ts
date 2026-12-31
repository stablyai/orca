import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import type { PendingProfileWork } from './pending-profile-work'

export type AdmittedDurableMutation = {
  persist: DurableProfileStateMutation<unknown>['persist']
  rollback?: () => void
  resolve: () => void
}

export type QueuedDurableMutationEntry = {
  admit: (
    run: <T>(mutate: () => DurableProfileStateMutation<T>) => DurableProfileStateMutation<T>
  ) => AdmittedDurableMutation
  reject: (error: unknown) => void
}

export type QueuedDurableMutationBatch = {
  entries: QueuedDurableMutationEntry[]
  keepOnWriteFailure: boolean
  pendingSnapshotFileWork: Promise<void> | null
}

/** What a queued snapshot write must cover; flushes that join it before it starts widen it. */
type SnapshotCapture = {
  skipIfClean: boolean
  /** Save every domain, not just tracked ones. */
  allDomains: boolean
  pendingSnapshotFileWork: Promise<void> | null
}

type QueuedSnapshot = { completion: Promise<void>; capture: SnapshotCapture }

/** Orders writes to the profile, and lets work that has not started yet join the write before it. */
export class ProfileWriteQueue {
  private snapshot: QueuedSnapshot | undefined
  /** The newest snapshot that has not begun, even once later writes queue behind it. */
  private waitingSnapshot: QueuedSnapshot | undefined
  private batch: QueuedDurableMutationBatch | undefined
  /** FIFO memory-admission tail serializing save-first and write-behind mutations without blocking on background snapshot flushes. */
  private lastAdmission: Promise<void> | undefined
  private lastBarrier: Promise<unknown> | undefined
  private retryDelayMs = 0
  lastSaveFailed = false

  constructor(private readonly pendingWork: PendingProfileWork) {}

  /** Settles once every mutation admitted so far has been applied in memory. */
  get admissions(): Promise<void> | undefined {
    return this.lastAdmission
  }

  get onlyBackgroundSnapshotsPending(): boolean {
    return Boolean(
      this.pendingWork.write &&
      !this.lastBarrier &&
      !this.lastAdmission &&
      !this.pendingWork.snapshotFileWork &&
      !this.pendingWork.hasOpenFlush
    )
  }

  /** The batch the next batchable mutation may join. */
  get openBatch(): QueuedDurableMutationBatch | undefined {
    return this.batch
  }

  /** Runs after every earlier write; work queued later cannot join a batch from before it. */
  enqueue<T>(
    operation: () => Promise<T>,
    waitBefore?: Promise<void>,
    background = false
  ): Promise<T> {
    this.closeBatches()
    const { pendingWork } = this
    const previousWrite = Promise.all([
      waitBefore ?? Promise.resolve(),
      pendingWork.write,
      pendingWork.snapshotFileWork ?? Promise.resolve()
    ]).then(() => {})
    const write = previousWrite.then(operation).finally(() => {
      if (this.lastBarrier === write) {
        this.lastBarrier = undefined
      }
      if (this.snapshot?.completion === write) {
        this.snapshot = undefined
      }
      if (this.waitingSnapshot?.completion === write) {
        this.waitingSnapshot = undefined
      }
    })
    if (!background) {
      this.lastBarrier = write
    }
    pendingWork.trackWrite(
      write
        .then(() => {})
        .catch((err) => {
          console.error('[persistence] Failed to write state:', err)
        })
    )
    return write
  }

  enqueueSnapshot(
    options: {
      background: boolean
      joinable: boolean
      /** Join a waiting snapshot from before later writes; it reads the state only when it begins. */
      joinsAnyWaiting: boolean
      skipIfClean: boolean
      allDomains: boolean
    },
    write: (capture: SnapshotCapture) => Promise<void>
  ): Promise<void> {
    const { background, joinable, joinsAnyWaiting, ...captured } = options
    const pendingSnapshotFileWork = this.pendingWork.snapshotFileWork
    const joined = joinsAnyWaiting ? this.waitingSnapshot : this.snapshot
    if (joinable && joined) {
      const { capture, completion } = joined
      capture.skipIfClean &&= captured.skipIfClean
      // Explicit flushes must still save every domain for getter edits outside tracked domains.
      capture.allDomains ||= !capture.skipIfClean
      capture.pendingSnapshotFileWork = pendingSnapshotFileWork
      if (!background) {
        this.lastBarrier = completion
      }
      return completion
    }
    const capture = { ...captured, pendingSnapshotFileWork }
    const run = () => {
      // Once batching starts, later flushes need fresh captures even without generation changes.
      if (this.snapshot?.capture === capture) {
        this.snapshot = undefined
      }
      if (this.waitingSnapshot?.capture === capture) {
        this.waitingSnapshot = undefined
      }
      return write(capture)
    }
    const completion = this.enqueue(run, undefined, background)
    if (joinable) {
      this.snapshot = this.waitingSnapshot = { completion, capture }
    }
    return completion
  }

  offerBatch(batch: QueuedDurableMutationBatch): void {
    this.batch = batch
  }

  closeBatch(batch: QueuedDurableMutationBatch): void {
    if (this.batch === batch) {
      this.batch = undefined
    }
  }

  closeBatches(): void {
    this.snapshot = undefined
    this.batch = undefined
  }

  trackAdmission(operation: Promise<unknown>): void {
    const tracked = operation
      .then(
        () => {},
        () => {}
      )
      .finally(() => {
        if (this.lastAdmission === tracked) {
          this.lastAdmission = undefined
        }
      })
    this.lastAdmission = tracked
  }

  /** Backs off further after each scheduled write that failed in a row. */
  nextRetryDelayMs(limits: { minMs: number; maxMs: number }): number {
    this.retryDelayMs = nextRetryDelayMs(this.retryDelayMs, limits)
    return this.retryDelayMs
  }

  forgetFailures(): void {
    this.retryDelayMs = 0
  }
}
