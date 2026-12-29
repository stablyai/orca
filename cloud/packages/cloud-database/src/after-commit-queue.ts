// One transaction attempt's afterCommit callbacks.
export class AfterCommitQueue {
  private callbacks: (() => void)[] | null = []

  add(fn: () => void): void {
    if (!this.callbacks) {
      throw new Error('after_commit_requires_open_transaction')
    }
    this.callbacks.push(fn)
  }

  discard(): void {
    this.callbacks = null
  }

  run(): void {
    const callbacks = this.callbacks ?? []
    this.callbacks = null
    for (const fn of callbacks) {
      try {
        const result: unknown = fn()
        if (result instanceof Promise) {
          result.catch(logAfterCommitFailure)
        }
      } catch (error) {
        logAfterCommitFailure(error)
      }
    }
  }
}

function logAfterCommitFailure(error: unknown): void {
  console.warn(
    JSON.stringify({
      event: 'orca_cloud_database_after_commit_failed',
      error: error instanceof Error ? error.name : typeof error
    })
  )
}
