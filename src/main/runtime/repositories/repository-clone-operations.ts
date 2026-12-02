import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'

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

export type CloneCancellation = {
  signal: AbortSignal
  seal(): void
}

export class RepositoryCloneOperations {
  private readonly inFlightByPath = new Map<string, Promise<void>>()
  private readonly cancellable = new Map<
    string,
    { controller: AbortController; sealed: boolean; finished: Promise<boolean> }
  >()

  async runAtPath<T>(pathKey: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.inFlightByPath.get(pathKey) ?? Promise.resolve()
    const { promise: current, resolve: release } = Promise.withResolvers<void>()
    const tail = previous.then(() => current)
    this.inFlightByPath.set(pathKey, tail)
    try {
      await waitForPromiseWithSignal(previous, signal)
      throwIfSignalAborted(signal)
      return await work()
    } finally {
      release()
      // A cancelled waiter can finish before the preceding clone releases the path.
      void tail.then(() => {
        if (this.inFlightByPath.get(pathKey) === tail) {
          this.inFlightByPath.delete(pathKey)
        }
      })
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
    const controller = new AbortController()
    let settle!: (cancelled: boolean) => void
    const job = {
      controller,
      sealed: false,
      finished: new Promise<boolean>((resolve) => {
        settle = resolve
      })
    }
    this.cancellable.set(key, job)
    let cancelled = false
    try {
      return await work({
        signal: controller.signal,
        seal: () => {
          job.sealed = true
        }
      })
    } catch (error) {
      cancelled = error instanceof RepositoryCloneCancelled
      throw error
    } finally {
      this.cancellable.delete(key)
      settle(cancelled)
    }
  }

  async cancel(deviceId: string, operationId: string): Promise<boolean> {
    const job = this.cancellable.get(JSON.stringify([deviceId, operationId]))
    if (!job || job.sealed) {
      return false
    }
    job.controller.abort(new RepositoryCloneCancelled('Clone cancelled'))
    return job.finished
  }
}
