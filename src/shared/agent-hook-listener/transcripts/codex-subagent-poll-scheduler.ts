/** Share one deadline timer while keeping each pane’s deadline/payload/cancellation independent. */
// Use elapsed monotonic time so wall-clock corrections cannot stretch poll deadlines.
const monotonicNow = (): number => performance.now()

export class CodexSubagentPollScheduler<T> {
  private readonly entries = new Map<string, { value: T; dueAt: number }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDueAt: number | undefined
  private timerGeneration = 0
  private flushing = false

  constructor(
    private readonly delayMs: number,
    private readonly onDue: (key: string, value: T) => void,
    private readonly now: () => number = monotonicNow
  ) {}

  has(key: string): boolean {
    return this.entries.has(key)
  }

  schedule(key: string, value: T, delayMs = this.delayMs): void {
    const prev = this.entries.get(key)
    const dueAt = this.now() + delayMs
    this.entries.delete(key)
    this.entries.set(key, { value, dueAt })
    if (this.flushing) {
      return
    }
    if (this.timer !== undefined && this.timerDueAt !== undefined) {
      if (dueAt < this.timerDueAt) {
        this.arm(dueAt)
        return
      }
      if (prev?.dueAt !== this.timerDueAt) {
        return
      }
    }
    this.arm()
  }

  clear(key: string): void {
    if (!this.entries.delete(key)) {
      return
    }
    if (this.entries.size === 0) {
      this.cancelTimer()
    }
  }

  clearAll(): void {
    this.entries.clear()
    this.cancelTimer()
  }

  get size(): number {
    return this.entries.size
  }

  private arm(forcedDueAt?: number): void {
    if (this.entries.size === 0) {
      this.cancelTimer()
      return
    }

    let nextDueAt = forcedDueAt ?? Number.POSITIVE_INFINITY
    if (forcedDueAt === undefined) {
      for (const entry of this.entries.values()) {
        nextDueAt = Math.min(nextDueAt, entry.dueAt)
      }
    }
    if (this.timer !== undefined && this.timerDueAt === nextDueAt) {
      return
    }
    if (this.timer !== undefined) {
      this.cancelTimer()
    }
    const generation = ++this.timerGeneration
    this.timerDueAt = nextDueAt
    const timer = setTimeout(
      () => {
        // Queued callbacks from replaced timers must not consume the active timer’s metadata or entries.
        if (this.timerGeneration !== generation || this.timer !== timer) {
          return
        }
        this.timer = undefined
        this.timerDueAt = undefined
        this.flush()
      },
      Math.max(0, nextDueAt - this.now())
    )
    this.timer = timer
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  private cancelTimer(): void {
    const timer = this.timer
    this.timer = undefined
    this.timerDueAt = undefined
    this.timerGeneration += 1
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }

  private flush(): void {
    const now = this.now()
    const dueEntries: { key: string; entry: { value: T; dueAt: number } }[] = []
    for (const [key, entry] of this.entries) {
      if (entry.dueAt <= now) {
        dueEntries.push({ key, entry })
      }
    }
    this.flushing = true
    try {
      // Re-check identity so earlier callbacks can cancel or replace unfired siblings.
      for (const { key, entry } of dueEntries) {
        if (this.entries.get(key) !== entry) {
          continue
        }
        this.entries.delete(key)
        this.onDue(key, entry.value)
      }
    } finally {
      this.flushing = false
      this.arm()
    }
  }
}
