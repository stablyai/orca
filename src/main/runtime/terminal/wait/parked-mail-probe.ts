/** Mail that arrived while a terminal was not taking input: retry eligibility on a bounded schedule.
 *  An idle agent produces no further status edge, so without a probe the mail would wait forever; the
 *  cap keeps a stale non-input status from polling a terminal that will never change on its own. */
export const PARKED_MAIL_PROBE_DELAYS_MS = [2_000, 10_000, 60_000, 300_000] as const

export class ParkedMailProbe {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly running = new Set<string>()

  constructor(
    private readonly deps: {
      /** Re-reads eligibility and delivers; true keeps probing while mail still waits. */
      attempt: (ptyId: string) => boolean
      delaysMs?: readonly number[]
    }
  ) {}

  arm(ptyId: string): void {
    // A probe's own delivery attempt re-enters the gate; it must not restart the chain.
    if (this.running.has(ptyId) || this.timers.has(ptyId)) {
      return
    }
    this.schedule(ptyId, 0)
  }

  forget(ptyId: string): void {
    const timer = this.timers.get(ptyId)
    if (timer) {
      clearTimeout(timer)
    }
    this.timers.delete(ptyId)
  }

  private schedule(ptyId: string, attempt: number): void {
    const delays = this.deps.delaysMs ?? PARKED_MAIL_PROBE_DELAYS_MS
    const delay = delays[attempt]
    if (delay === undefined) {
      this.timers.delete(ptyId)
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(ptyId)
      this.running.add(ptyId)
      let waiting = false
      try {
        waiting = this.deps.attempt(ptyId)
      } finally {
        this.running.delete(ptyId)
      }
      if (waiting) {
        this.schedule(ptyId, attempt + 1)
      }
    }, delay)
    timer.unref?.()
    this.timers.set(ptyId, timer)
  }
}
