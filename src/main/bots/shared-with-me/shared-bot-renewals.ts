import type { SharedBotHostEntry } from './shared-bot-host-store'

export class SharedBotRenewals {
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly save: () => void) {}

  record(entries: SharedBotHostEntry[], shareId: string, renewedAt: number): SharedBotHostEntry[] {
    const entry = entries.find((current) => current.shareId === shareId)
    if (!entry?.resume) {
      return entries
    }
    const next = { ...entry, resume: { ...entry.resume, renewedAt } }
    // Bound the delay from the first renewal even during a steady stream of reconnects.
    this.timer ??= setTimeout(this.save, 100)
    return entries.map((current) => (current === entry ? next : current))
  }

  flush(): void {
    if (this.timer) {
      this.save()
    }
  }

  includedInWrite(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
