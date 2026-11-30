const PROFILE_CONNECTOR_SETTLE_TIMEOUT_MS = 20_000

/** Retired work stays owned by the outgoing store even when a switch times out and is retried. */
export class ConnectorProfileWork {
  paused = false
  private readonly pending = new Set<Promise<unknown>>()
  private readonly retiring = new Set<Promise<unknown>>()

  hold(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.paused) {
      throw new Error('connector_profile_switch_in_progress')
    }
    const running = operation()
    this.pending.add(running)
    try {
      return await running
    } finally {
      this.pending.delete(running)
    }
  }

  async settle(retirements: readonly (Promise<unknown> | undefined)[]): Promise<void> {
    for (const retirement of retirements) {
      if (retirement) {
        this.retiring.add(retirement)
        void retirement.finally(() => this.retiring.delete(retirement)).catch(() => {})
      }
    }
    const deadline = Promise.withResolvers<void>()
    const timer = setTimeout(() => {
      deadline.reject(new Error('orca_profile_connector_settle_timeout'))
    }, PROFILE_CONNECTOR_SETTLE_TIMEOUT_MS)
    const settled = Promise.all([
      Promise.allSettled(this.retiring),
      Promise.allSettled(this.pending)
    ]).then(([retired]) => {
      for (const result of retired) {
        if (result.status === 'rejected') {
          throw new Error('orca_profile_connector_work_failed', { cause: result.reason })
        }
      }
    })
    try {
      await Promise.race([settled, deadline.promise])
    } finally {
      clearTimeout(timer)
    }
  }
}
