import { MIN_REFETCH_MS } from './service-types'
export class CodexAutoResetSchedule {
  private nextAt = Infinity
  private lastAt = 0
  private poller: (() => Promise<void>) | null = null
  set(poller: (() => Promise<void>) | null): boolean {
    if (this.poller === poller) {
      return false
    }
    this.poller = poller
    this.nextAt = poller ? Date.now() : Infinity
    return true
  }
  dueAt(now: number): number | null {
    return this.poller ? (now < this.lastAt ? now : this.nextAt) : null
  }
  async run(): Promise<void> {
    this.lastAt = Date.now()
    this.nextAt = this.lastAt + MIN_REFETCH_MS
    await this.poller?.()
  }
}
