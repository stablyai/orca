/** Serializes one taker's question decisions and holds them while a Home is being replaced. */
export class QuestionDecisionQueue {
  private readonly queued = new Set<string>()
  private readonly chains = new Map<string, Promise<void>>()
  private readonly holds = new Map<string, number>()

  constructor(private readonly decide: (taker: string) => Promise<void>) {}

  isHeld(taker: string): boolean {
    return this.holds.has(taker)
  }

  request(taker: string): void {
    if (this.holds.has(taker) || this.queued.has(taker)) {
      return
    }
    this.queued.add(taker)
    const next = (this.chains.get(taker) ?? Promise.resolve())
      .then(async () => {
        this.queued.delete(taker)
        if (!this.holds.has(taker)) {
          await this.decide(taker)
        }
      })
      .catch((error: unknown) => {
        console.warn('[agent-questions] a question decision failed', error)
      })
    this.chains.set(taker, next)
    void next.then(() => {
      if (this.chains.get(taker) === next) {
        this.chains.delete(taker)
      }
    })
  }

  hold(taker: string): () => void {
    this.holds.set(taker, (this.holds.get(taker) ?? 0) + 1)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const remaining = (this.holds.get(taker) ?? 0) - 1
      if (remaining > 0) {
        this.holds.set(taker, remaining)
        return
      }
      this.holds.delete(taker)
      this.request(taker)
    }
  }

  /** Resolves once every queued decision has run; tests and shutdown only. */
  async settled(): Promise<void> {
    while (this.chains.size > 0) {
      await Promise.all(this.chains.values())
    }
  }
}
