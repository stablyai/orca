import { runWithClonePathLock } from '../../git/repositories/cloning/clone-path-lock'

export const CLONE_CANCEL_TERMINATION_WAIT_MS = 10_000

export function waitForCloneChildTermination(
  terminated: Promise<void>,
  timeoutMs = CLONE_CANCEL_TERMINATION_WAIT_MS
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
    void terminated.then(
      () => {
        clearTimeout(timer)
        resolve(true)
      },
      () => {
        clearTimeout(timer)
        resolve(false)
      }
    )
  })
}

export class RepositoryCloneCancelled extends Error {}

export type CloneCancelOutcome = 'cancelled' | 'finished' | 'unconfirmed'

export type CloneCancellation = {
  signal: AbortSignal
  seal(): void
  /** Clears an unconfirmed cancellation record once delayed tree termination and cleanup succeed. */
  markCleanedUpAfterUnconfirmed(): void
}

const MAX_UNCONFIRMED_RECORDS = 64
const MAX_CONFIRMED_FINISHED_RECORDS = 256

export class RepositoryCloneOperations {
  private readonly cancellable = new Map<
    string,
    { controller: AbortController; sealed: boolean; finished: Promise<CloneCancelOutcome> }
  >()
  // Keyed with a per-run token so delayed cleanup from an earlier run cannot clear a newer run's record.
  private readonly unconfirmed = new Map<string, symbol>()
  private readonly confirmedFinished = new Set<string>()
  private hasEvictedUnconfirmed = false

  runAtPath<T>(pathKey: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return runWithClonePathLock(pathKey, work, signal)
  }

  private recordConfirmedFinished(key: string): void {
    this.confirmedFinished.delete(key)
    this.confirmedFinished.add(key)
    if (this.confirmedFinished.size > MAX_CONFIRMED_FINISHED_RECORDS) {
      const oldest = this.confirmedFinished.values().next().value
      if (oldest !== undefined) {
        this.confirmedFinished.delete(oldest)
      }
    }
  }

  async run<T>(
    deviceId: string,
    operationId: string,
    work: (cancellation: CloneCancellation) => Promise<T>
  ): Promise<T> {
    const key = JSON.stringify([deviceId, operationId])
    if (this.cancellable.has(key)) {
      throw new Error('A clone is already running for this operation')
    }
    const runToken = Symbol('clone-run')
    this.unconfirmed.delete(key)
    this.confirmedFinished.delete(key)
    const controller = new AbortController()
    let settle!: (outcome: CloneCancelOutcome) => void
    const job = {
      controller,
      sealed: false,
      finished: new Promise<CloneCancelOutcome>((resolve) => {
        settle = resolve
      })
    }
    this.cancellable.set(key, job)
    let outcome: CloneCancelOutcome = 'finished'
    try {
      return await work({
        signal: controller.signal,
        seal: () => {
          job.sealed = true
        },
        markCleanedUpAfterUnconfirmed: () => {
          if (this.unconfirmed.get(key) === runToken) {
            this.unconfirmed.delete(key)
            this.recordConfirmedFinished(key)
          }
        }
      })
    } catch (error) {
      if (error instanceof RepositoryCloneCancelled) {
        outcome = 'cancelled'
      } else if (controller.signal.aborted) {
        outcome = 'unconfirmed'
      }
      throw error
    } finally {
      this.cancellable.delete(key)
      if (outcome === 'unconfirmed') {
        this.unconfirmed.set(key, runToken)
        if (this.unconfirmed.size > MAX_UNCONFIRMED_RECORDS) {
          const oldest = this.unconfirmed.keys().next().value
          if (oldest !== undefined) {
            this.unconfirmed.delete(oldest)
            this.hasEvictedUnconfirmed = true
          }
        }
      } else {
        this.recordConfirmedFinished(key)
      }
      settle(outcome)
    }
  }

  async cancelWithOutcome(deviceId: string, operationId: string): Promise<CloneCancelOutcome> {
    const key = JSON.stringify([deviceId, operationId])
    const job = this.cancellable.get(key)
    if (!job) {
      if (this.unconfirmed.has(key)) {
        return 'unconfirmed'
      }
      if (this.confirmedFinished.has(key)) {
        return 'finished'
      }
      return this.hasEvictedUnconfirmed ? 'unconfirmed' : 'finished'
    }
    if (job.sealed) {
      return job.finished
    }
    job.controller.abort(new RepositoryCloneCancelled('Clone cancelled'))
    return job.finished
  }

  async cancel(deviceId: string, operationId: string): Promise<boolean> {
    return (await this.cancelWithOutcome(deviceId, operationId)) === 'cancelled'
  }
}
