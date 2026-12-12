/** Coalesce commits during recovery. Leave no timer behind when the queue is empty. */
export class ItemReminderSchedule {
  private timer?: ReturnType<typeof setTimeout>
  private running = false
  private requested = false
  private stopped = false
  private backoff = 1000

  constructor(private readonly drain: () => Promise<number | undefined>) {}

  request() {
    if (this.stopped) {
      return
    }
    if (this.running) {
      this.requested = true
      return
    }
    this.schedule(0)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }

  private schedule(delay: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run(), Math.min(delay, 2147483647))
    this.timer.unref()
  }

  private async run() {
    this.running = true
    let due: number | undefined
    try {
      due = await this.drain()
    } catch {
      console.warn('[bots] Item reminder recovery failed')
      due = 0
    } finally {
      this.running = false
    }
    if (this.stopped) {
      return
    }
    if (this.requested) {
      this.requested = false
      this.schedule(0)
    } else if (due !== undefined && due <= Date.now()) {
      this.schedule(this.backoff)
      this.backoff = Math.min(this.backoff * 2, 60000)
    } else {
      this.backoff = 1000
      if (due !== undefined) {
        this.schedule(due - Date.now())
      }
    }
  }
}
