export class RepositoryCloneCancelled extends Error {}

export type CloneCancellation = {
  signal: AbortSignal
  seal(): void
}

export class RepositoryCloneOperations {
  private readonly cancellable = new Map<
    string,
    { controller: AbortController; sealed: boolean; finished: Promise<boolean> }
  >()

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
