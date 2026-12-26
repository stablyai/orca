import { setImmediate as yieldToEventLoop } from 'node:timers/promises'

/** Ticks one pane per event-loop turn, so many waited-on panes never add up to one long stall. */
export class IdlePaneSweep {
  private running = false

  constructor(
    private readonly waitsByPtyId: ReadonlyMap<string, unknown>,
    private readonly tickPane: (ptyId: string) => void
  ) {}

  /** A pass still running covers the next interval, so slow passes never overlap. */
  async run(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    try {
      for (const ptyId of Array.from(this.waitsByPtyId.keys())) {
        if (this.waitsByPtyId.size === 0) {
          return
        }
        this.tickPane(ptyId)
        await yieldToEventLoop()
      }
    } finally {
      this.running = false
    }
  }
}
