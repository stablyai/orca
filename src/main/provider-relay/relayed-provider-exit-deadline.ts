/**
 * Stall-only deadline for a parked daemon exit once `releaseOutput()` has started:
 * resets whenever held replay makes forward progress and clears on detach or exit.
 */
export class RelayedProviderExitDeadline {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly waitMs: number,
    private readonly onStalled: () => void
  ) {}

  arm(): void {
    if (this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.onStalled()
    }, this.waitMs)
    this.timer.unref?.()
  }

  reset(): void {
    if (!this.timer) {
      return
    }
    this.clear()
    this.arm()
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
