export class BotBudgetTerminalSourceEnds {
  private readonly pending = new Map<string, number>()
  private flushing: Promise<void> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly write: (sourceId: string, observedAt: number) => Promise<void>,
    private readonly failed: (error: unknown) => void
  ) {}

  record(sourceIds: readonly string[], observedAt: number): Promise<void> {
    for (const sourceId of sourceIds) {
      this.pending.set(sourceId, Math.min(this.pending.get(sourceId) ?? observedAt, observedAt))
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
    for (const [sourceId, observedAt] of [...this.pending]) {
      try {
        await this.write(sourceId, observedAt)
        if (this.pending.get(sourceId) === observedAt) {
          this.pending.delete(sourceId)
        }
      } catch (error) {
        this.failed(error)
      }
    }
  }
}
