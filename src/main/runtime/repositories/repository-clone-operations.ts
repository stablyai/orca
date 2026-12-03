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

export class RepositoryCloneOperations {
  private readonly cancellable = new Map<
    string,
    { controller: AbortController; sealed: boolean; finished: Promise<CloneCancelOutcome> }
  >()
  private readonly unconfirmed = new Set<string>()

  runAtPath<T>(pathKey: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return runWithClonePathLock(pathKey, work, signal)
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
    this.unconfirmed.delete(key)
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
          this.unconfirmed.delete(key)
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
        this.unconfirmed.add(key)
        if (this.unconfirmed.size > MAX_UNCONFIRMED_RECORDS) {
          const oldest = this.unconfirmed.values().next().value
          if (oldest !== undefined) {
            this.unconfirmed.delete(oldest)
          }
        }
      }
      settle(outcome)
    }
  }

  async cancelWithOutcome(deviceId: string, operationId: string): Promise<CloneCancelOutcome> {
    const key = JSON.stringify([deviceId, operationId])
    const job = this.cancellable.get(key)
    if (!job) {
      return this.unconfirmed.has(key) ? 'unconfirmed' : 'finished'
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
