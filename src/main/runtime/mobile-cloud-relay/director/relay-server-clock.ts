// A clock change since the sample, or on Linux a sleep, makes the two local clocks disagree by more.
const MAX_ELAPSED_DISAGREEMENT_MS = 5_000

/**
 * Server time from the Date header of the last token or assign answer. Used only once the local
 * clock has failed a host challenge that server time accepts; until then every reader stays local.
 */
export class RelayServerClock {
  private sample: { serverMs: number; localMs: number; monotonicMs: number } | null = null
  private localIsWrong = false

  constructor(
    readonly localNow: () => number = Date.now,
    private readonly onLocalFoundWrong: () => void = () => {}
  ) {}

  /** `send`, reading the time from each successful answer. */
  observing(send: typeof globalThis.fetch): typeof globalThis.fetch {
    return async (input, init) => {
      const response = await send(input, init)
      if (response.ok) {
        this.learn(response)
      }
      return response
    }
  }

  learn(response: Pick<Response, 'headers'>): void {
    const serverMs = Date.parse(response.headers.get('date') ?? '')
    if (Number.isFinite(serverMs)) {
      this.sample = { serverMs, localMs: this.localNow(), monotonicMs: performance.now() }
    }
  }

  /** Judges by server time what the local clock failed; agreement proves the local clock wrong. */
  confirms(isFresh: (now: number) => boolean): boolean {
    const serverNow = this.serverNow()
    if (serverNow === null || !isFresh(serverNow)) {
      return false
    }
    if (!this.localIsWrong) {
      this.localIsWrong = true
      const offsetMs = this.localNow() - serverNow
      console.warn(`[relay] local clock is wrong, using server time offsetMs=${offsetMs}`)
      this.onLocalFoundWrong()
    }
    return true
  }

  /** For server-issued deadlines: a clock minutes fast would renew a 5 min token in a tight loop. */
  now(): number {
    return (this.localIsWrong ? this.serverNow() : null) ?? this.localNow()
  }

  private serverNow(): number | null {
    if (!this.sample) {
      return null
    }
    const elapsedMs = performance.now() - this.sample.monotonicMs
    const localElapsedMs = this.localNow() - this.sample.localMs
    return Math.abs(localElapsedMs - elapsedMs) <= MAX_ELAPSED_DISAGREEMENT_MS
      ? Math.round(this.sample.serverMs + elapsedMs)
      : null
  }
}
