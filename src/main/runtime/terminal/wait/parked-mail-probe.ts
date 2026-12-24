/** Mail that arrived while a terminal was not taking input: retry eligibility on a bounded schedule.
 *  An idle agent produces no further status edge, so without a probe the mail would wait forever; the
 *  cap keeps a stale non-input status from polling a terminal that will never change on its own. */
export const PARKED_MAIL_PROBE_DELAYS_MS = [2_000, 10_000, 60_000, 300_000] as const

export class ParkedMailProbe {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly running = new Map<string, object>()
  /** One identity per armed chain, so a forget() during an async attempt invalidates it. */
  private readonly chains = new Map<string, object>()

  constructor(
    private readonly deps: {
      /** Re-reads eligibility and delivers; true keeps probing while mail still waits. */
      attempt: (ptyId: string) => boolean | Promise<boolean>
      /** The bounded schedule is spent; the owner drops its per-PTY state here. */
      exhausted?: (ptyId: string) => void
      delaysMs?: readonly number[]
    }
  ) {}

  arm(ptyId: string): void {
    // An attempt in flight owns its chain; a forgotten chain no longer does.
    const chain = this.chains.get(ptyId)
    if (this.timers.has(ptyId) || (chain !== undefined && this.running.get(ptyId) === chain)) {
      return
    }
    this.chains.set(ptyId, {})
    // A new chain armed during a running attempt starts when that attempt settles.
    if (!this.running.has(ptyId)) {
      this.schedule(ptyId, 0)
    }
  }

  forget(ptyId: string): void {
    const timer = this.timers.get(ptyId)
    if (timer) {
      clearTimeout(timer)
    }
    this.timers.delete(ptyId)
    this.chains.delete(ptyId)
  }

  private schedule(ptyId: string, attempt: number): void {
    const delays = this.deps.delaysMs ?? PARKED_MAIL_PROBE_DELAYS_MS
    const chain = this.chains.get(ptyId)
    const delay = delays[attempt]
    if (!chain) {
      return
    }
    if (delay === undefined) {
      this.timers.delete(ptyId)
      this.chains.delete(ptyId)
      this.deps.exhausted?.(ptyId)
      return
    }
    const timer = setTimeout(() => {
      if (this.chains.get(ptyId) !== chain) {
        return
      }
      this.timers.delete(ptyId)
      this.running.set(ptyId, chain)
      void Promise.resolve(this.deps.attempt(ptyId))
        .then((waiting) => {
          if (this.chains.get(ptyId) !== chain) {
            return
          }
          if (waiting) {
            this.schedule(ptyId, attempt + 1)
          } else {
            this.chains.delete(ptyId)
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (this.running.get(ptyId) === chain) {
            this.running.delete(ptyId)
          }
          if (!this.timers.has(ptyId) && this.chains.has(ptyId)) {
            this.schedule(ptyId, 0)
          }
        })
    }, delay)
    timer.unref?.()
    this.timers.set(ptyId, timer)
  }
}
