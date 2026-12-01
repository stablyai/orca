import type { OrchestrationDb } from '../../db/orchestration-db'

/** Only failed writes arm this retry. One timer per host, with bounded work per tick. */
export class WorkerTurnFailureRetries {
  private readonly pending = new Map<string, { db: OrchestrationDb; retry: () => boolean }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private delay = 1000

  constructor(private readonly currentDb: () => OrchestrationDb | null) {}

  defer(db: OrchestrationDb, id: string, retry: () => boolean): void {
    this.pending.set(id, { db, retry })
    this.arm()
  }

  private arm(): void {
    if (this.timer || this.pending.size === 0) {
      return
    }
    this.timer = setTimeout(() => this.drain(), this.delay)
    this.timer.unref?.()
  }

  private drain(): void {
    this.timer = undefined
    const db = this.currentDb()
    const count = Math.min(this.pending.size, 16)
    const entries = this.pending.entries()
    for (let i = 0; i < count; i += 1) {
      const entry = entries.next()
      if (entry.done) {
        break
      }
      const [id, item] = entry.value
      this.pending.delete(id)
      if (item.db === db && !item.retry()) {
        this.pending.set(id, item)
      }
    }
    this.delay = this.pending.size === 0 ? 1000 : Math.min(30000, this.delay * 2)
    this.arm()
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending.clear()
    this.delay = 1000
  }
}
