/** Runs one spawn, close or adoption of a session at a time, so they cannot race on its history. */
export class DaemonPtyHistoryLocks {
  private readonly tails = new Map<string, Promise<void>>()

  constructor(private readonly keepsHistory: boolean) {}

  async run<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    if (!this.keepsHistory) {
      return await operation()
    }
    const previous = this.tails.get(sessionId) ?? Promise.resolve()
    const { promise: current, resolve: release } = Promise.withResolvers<void>()
    const tail = previous.then(
      () => current,
      () => current
    )
    this.tails.set(sessionId, tail)
    await previous.catch(() => {})
    try {
      return await operation()
    } finally {
      release()
      if (this.tails.get(sessionId) === tail) {
        this.tails.delete(sessionId)
      }
    }
  }
}
