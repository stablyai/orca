type CoverageEnd = { sourceId: string; botId?: string; now: number }

/** Keeps each end until the ledger takes it, with the time it was first seen. */
export class BotBudgetCoverageEnds<End extends CoverageEnd = CoverageEnd> {
  private readonly pending = new Map<string, End>()
  private flushing: Promise<void> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly write: (end: End) => Promise<void>,
    private readonly failed: (error: unknown) => void
  ) {}

  record(ends: readonly End[]): Promise<void> {
    for (const end of ends) {
      const key = JSON.stringify([end.sourceId, end.botId])
      const known = this.pending.get(key)
      if (!known || end.now < known.now) {
        this.pending.set(key, end)
      }
    }
    return this.flush()
  }

  flush(): Promise<void> {
    if (this.flushing) {
      return this.flushing
    }
    if (this.retry) {
      clearTimeout(this.retry)
      this.retry = undefined
    }
    this.flushing = this.drain().finally(() => {
      this.flushing = undefined
      if (this.pending.size) {
        this.retry = setTimeout(() => {
          this.retry = undefined
          void this.flush()
        }, 1000)
        this.retry.unref?.()
      }
    })
    return this.flushing
  }

  private async drain(): Promise<void> {
    // oxlint-disable-next-line unicorn/no-useless-spread -- Snapshot the batch before awaited writes can enqueue more exits.
    for (const [key, end] of [...this.pending]) {
      try {
        await this.write(end)
        if (this.pending.get(key) === end) {
          this.pending.delete(key)
        }
      } catch (error) {
        this.failed(error)
      }
    }
  }
}
