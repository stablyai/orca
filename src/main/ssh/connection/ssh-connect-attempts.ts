import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import { createSshOperationAbortError } from './ssh-exec-options'

/** Numbers connect attempts, so a superseded one knows it no longer speaks for its connection. */
export class SshConnectAttempts {
  private newest = 0
  private disposed = false

  get generation(): number {
    return this.newest
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  /** Starts a new generation, superseding any attempt still in flight. */
  claim(): number {
    return ++this.newest
  }

  dispose(): void {
    this.disposed = true
    this.newest += 1
  }

  isNewest(generation: number): boolean {
    return generation === this.newest
  }

  isCurrent(generation: number): boolean {
    return !this.disposed && this.isNewest(generation)
  }

  assertCurrent(generation: number): void {
    if (!this.isCurrent(generation)) {
      throw createCancelledConnectAttemptError()
    }
  }

  /** Work after disconnect() fails with the operation abort error. */
  async runAdmitted<T>(operation: () => Promise<T>): Promise<T> {
    if (this.disposed) {
      throw createSshOperationAbortError()
    }
    return operation()
  }
}
