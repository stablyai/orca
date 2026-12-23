import type { MobileRelayDirectUpgradeResult } from './mobile-relay-direct-upgrade'
import type { ForegroundNudgeReason } from '../connection/connection-state'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { HostProfile } from '../../host-catalog/host-profile'

type Dependencies = {
  upgrade: (
    client: StableLogicalRpcClient,
    host: HostProfile
  ) => Promise<MobileRelayDirectUpgradeResult | null>
  onUpgraded: (result: MobileRelayDirectUpgradeResult) => Promise<void>
}

// Cooldown after a null relay response: one bounded retry covers slow desktop brokers, then stays quiet.
const RELAY_UNAVAILABLE_SETTLE_MS = 60_000

export class MobileRelayDirectUpgradeController {
  private foreground = true
  /** The app backgrounded since the last real return, even if the endpoint stayed foreground. */
  private appBackgroundedSinceResume = false
  private stopped = false
  private inFlight = false
  private settledAt: number | null = null
  private oneShotDone = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private connectionEpoch = 0
  private resumedThisTick = false
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly logical: StableLogicalRpcClient,
    private readonly host: HostProfile,
    private readonly dependencies: Dependencies
  ) {}

  async start(): Promise<void> {
    this.unsubscribe = this.logical.onStateChange((state) => {
      this.resetEpoch()
      if (state === 'connected') {
        void this.tryUpgrade()
      }
    })
    if (this.logical.getState() === 'connected') {
      await this.tryUpgrade()
    }
  }

  /** See MobileRelayBackgroundGrace.noteAppBackgrounded: the app backgrounded under a keep-alive. */
  noteAppBackgrounded(): void {
    this.appBackgroundedSinceResume = true
  }

  setForeground(foreground: boolean, fromBackground = true): void {
    if (this.stopped) {
      return
    }
    // A keep-alive can hold the endpoint foreground across a real backgrounding, so the latch
    // decides, not the flag alone.
    const resumingFromBackground =
      foreground && fromBackground && (!this.foreground || this.appBackgroundedSinceResume)
    if (resumingFromBackground) {
      this.appBackgroundedSinceResume = false
    }
    this.foreground = foreground
    if (!foreground) {
      this.clearRetryTimer()
      return
    }
    if (resumingFromBackground) {
      this.markResume()
    }
    if (this.logical.getState() === 'connected') {
      if (
        this.isSettled() &&
        !this.oneShotDone &&
        this.retryTimer === null &&
        this.settledAt !== null
      ) {
        this.scheduleRetryAfterCooldown(
          Math.max(0, RELAY_UNAVAILABLE_SETTLE_MS - (Date.now() - this.settledAt))
        )
      } else {
        void this.tryUpgrade()
      }
    }
  }

  // Without a relay, direct already self-probes on foreground; nudge only the pending upgrade.
  nudge(reason: ForegroundNudgeReason = 'focus'): void {
    if (reason === 'app-resume') {
      this.markResume()
    }
    if (reason !== 'network-change') {
      this.foreground = true
    }
    if (this.foreground && this.logical.getState() === 'connected') {
      void this.tryUpgrade()
    }
  }

  private isSettled(): boolean {
    if (this.settledAt === null) {
      return false
    }
    const elapsed = Date.now() - this.settledAt
    return this.oneShotDone || (elapsed >= 0 && elapsed < RELAY_UNAVAILABLE_SETTLE_MS)
  }

  private resetEpoch(): void {
    this.clearRetryTimer()
    this.connectionEpoch += 1
    this.settledAt = null
    this.oneShotDone = false
  }

  private markResume(): void {
    if (this.resumedThisTick) {
      return
    }
    this.resumedThisTick = true
    queueMicrotask(() => {
      this.resumedThisTick = false
    })
    this.resetEpoch()
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private scheduleRetryAfterCooldown(delayMs = RELAY_UNAVAILABLE_SETTLE_MS): void {
    this.clearRetryTimer()
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.oneShotDone = true
      if (!this.stopped && this.foreground && this.logical.getState() === 'connected') {
        this.settledAt = null
        void this.tryUpgrade()
      }
    }, delayMs)
  }

  stop(): void {
    this.stopped = true
    this.clearRetryTimer()
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  private async tryUpgrade(): Promise<void> {
    if (this.stopped || !this.foreground || this.inFlight || this.isSettled()) {
      return
    }
    if (this.settledAt !== null) {
      this.oneShotDone = true
      this.settledAt = null
    }
    this.clearRetryTimer()
    const epoch = this.connectionEpoch
    let upgraded = false
    this.inFlight = true
    try {
      const result = await this.dependencies.upgrade(this.logical, this.host)
      if (this.stopped) {
        return
      }
      if (!result) {
        if (this.connectionEpoch === epoch) {
          this.settledAt = Date.now()
          if (!this.oneShotDone && this.foreground && this.logical.getState() === 'connected') {
            this.scheduleRetryAfterCooldown()
          }
        }
        return
      }
      upgraded = true
      this.unsubscribe?.()
      this.unsubscribe = null
      await this.dependencies.onUpgraded(result)
    } catch {
      // Why: the journal survives transient auth/control failure; retry only on
      // the next authenticated reconnect or foreground transition.
    } finally {
      this.inFlight = false
      if (
        !upgraded &&
        !this.stopped &&
        !this.isSettled() &&
        this.foreground &&
        this.connectionEpoch !== epoch &&
        this.logical.getState() === 'connected'
      ) {
        void this.tryUpgrade()
      }
    }
  }
}
