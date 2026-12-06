import type { RelayRetryDelays } from './mobile-relay-retry-delays'
import type { RelayRetryTimer } from './mobile-relay-retry-timer'

// Slow, escalating reprobes under a recovery gate; each fired gated tick earns one pass through the gate.
export class RelayGateReprobe {
  private streak = 0
  private pass = false

  constructor(
    private readonly timer: RelayRetryTimer,
    private readonly delays: RelayRetryDelays,
    private readonly gated: () => boolean,
    private readonly onRetry: () => void,
    // A director Retry-After (booked in the controller's next attempt) is a floor for reprobes too.
    private readonly floorAt: () => number
  ) {}

  delayMs = (): number => this.delays.gateReprobeDelayMs(this.streak)

  resetCadence(): void {
    this.streak = 0
  }

  reset(): void {
    this.streak = 0
    this.pass = false
  }

  dropPass(): void {
    this.pass = false
  }

  takePass(): boolean {
    const pass = this.pass
    this.pass = false
    return pass
  }

  schedule(): void {
    this.scheduleTick(this.delayMs(), true)
  }

  scheduleTick(delay: number, mintPass: boolean): void {
    this.timer.scheduleTick(Math.max(delay, this.floorAt() - this.timer.now()), () => {
      // Advance cadence once per fired tick, not on repeated arm attempts.
      this.streak = Math.min(this.streak + 1, 8)
      // Mint only while a gate holds so a later gate cannot spend a stale pass.
      if (mintPass && this.gated()) {
        this.pass = true
      }
      this.onRetry()
    })
  }
}
