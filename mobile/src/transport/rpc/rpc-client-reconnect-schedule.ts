import { isAppInBackground, isAppOutsideForeground } from '../connection/socket-deadline-clock'
import type { ForegroundNudgeReason } from '../connection/connection-state'
import { NETWORK_FOLLOW_UP_STALE_DIAL_AGE_MS } from './rpc-stale-dial'

const RECONNECT_DELAYS = [500, 1000, 2000, 4000, 8000, 15_000, 30_000, 60_000]
export const RPC_RECONNECT_ATTEMPT_LIMIT = 12
const TRICKLE_RECONNECT_DELAY_MS = 90_000
const DORMANT_TAILNET_RETRY_MS = 5 * 60_000
const DORMANT_TAILNET_MIN_RETRY_MS = 120_000
const NETWORK_HINT_QUIET_MS = 30_000
const NETWORK_FIRST_RETRY_DELAY_MS = 2_000
// First drop right after foreground return is usually an OS-killed background socket; redial without backoff.
const DIRECT_RESUME_IMMEDIATE_REDIAL_WINDOW_MS = 5_000

type ReconnectScheduleOptions = {
  tailnetEndpoint: boolean
  previouslyConnected?: boolean
  openConnection: () => void
  rejectConnectWaiters: (reason: string) => void
  emitLog: (message: string, detail: string) => void
}

export class RpcClientReconnectSchedule {
  private attempt = 0
  private connectedOnce: boolean
  private timer: ReturnType<typeof setTimeout> | null = null
  private networkBurstStartedAt: number | null = null
  private networkFollowUpUsed = false
  private networkFollowUpTimer: ReturnType<typeof setTimeout> | null = null
  private networkTrailingTimer: ReturnType<typeof setTimeout> | null = null
  private expeditedDial: 'first-network-hint' | 'other' | null = null
  private lastDormantResumeAt: number | null = null
  private lastAppResumeAt: number | null = null

  constructor(private readonly options: ReconnectScheduleOptions) {
    this.connectedOnce = options.previouslyConnected === true
  }

  getAttempt(): number {
    return this.attempt
  }

  authenticated(): void {
    this.attempt = 0
    this.connectedOnce = true
    this.lastAppResumeAt = null
    this.networkBurstStartedAt = null
    this.networkFollowUpUsed = false
    this.expeditedDial = null
    this.clearNetworkTimers()
  }

  noteConnectedAppResume(): void {
    this.lastAppResumeAt = Date.now()
  }

  clearConnectedAppResume(): void {
    this.lastAppResumeAt = null
  }

  consumeImmediateResumeRedial(): boolean {
    if (
      isAppOutsideForeground() ||
      this.lastAppResumeAt === null ||
      this.attempt > 0 ||
      Date.now() - this.lastAppResumeAt > DIRECT_RESUME_IMMEDIATE_REDIAL_WINDOW_MS
    ) {
      return false
    }
    this.lastAppResumeAt = null
    return true
  }

  schedule(): void {
    // Pause background reconnects without burning retry attempts or spinning timers; app-resume redials immediately.
    if (isAppInBackground()) {
      this.clearBackoff()
      return
    }
    const retryDelay = RECONNECT_DELAYS[Math.min(this.attempt, RECONNECT_DELAYS.length - 1)]!
    const exhausted = this.attempt >= RPC_RECONNECT_ATTEMPT_LIMIT
    const expeditedDial = this.expeditedDial
    this.expeditedDial = null
    // Every failed dial advances the ladder so periodic network hints cannot starve cold Tailnet dormancy.
    this.attempt = Math.min(this.attempt + 1, RPC_RECONNECT_ATTEMPT_LIMIT)
    const dormant = this.isDormant()
    const retrySoon = expeditedDial === 'first-network-hint' && !dormant
    const slow = (exhausted || dormant) && !retrySoon
    const backoffMs = dormant
      ? DORMANT_TAILNET_RETRY_MS
      : exhausted
        ? TRICKLE_RECONNECT_DELAY_MS
        : retryDelay
    const delayMs = retrySoon ? Math.min(NETWORK_FIRST_RETRY_DELAY_MS, backoffMs) : backoffMs
    if (slow) {
      this.options.rejectConnectWaiters('Connection retry limit reached')
    }
    console.log('[net] scheduleReconnect', {
      delayMs,
      attempt: this.attempt,
      slow
    })
    this.options.emitLog(
      `Reconnect scheduled in ${delayMs}ms`,
      slow ? `Attempt ${this.attempt} (slow retry)` : `Attempt ${this.attempt}`
    )
    this.armBackoff(delayMs)
  }

  restoreDormantBackoff(): void {
    if (this.isDormant() && !isAppInBackground() && this.timer === null) {
      this.armBackoff(DORMANT_TAILNET_RETRY_MS)
    }
  }

  private isDormant(): boolean {
    return (
      this.options.tailnetEndpoint &&
      !this.connectedOnce &&
      this.attempt >= RPC_RECONNECT_ATTEMPT_LIMIT
    )
  }

  canRetryFromHint(reason: ForegroundNudgeReason, dialAgeMs: number): boolean {
    if (reason === 'focus' || !this.isDormant()) {
      return true
    }
    if (isAppOutsideForeground()) {
      return false
    }
    if (reason === 'app-resume') {
      const lastResume = this.lastDormantResumeAt
      // Returning from Tailscale settings can restore the path just after an automatic dial failed.
      return lastResume === null || Date.now() - lastResume >= DORMANT_TAILNET_MIN_RETRY_MS
    }
    return dialAgeMs >= DORMANT_TAILNET_MIN_RETRY_MS
  }

  retryAfterNetworkHint(retry: (followUp: boolean) => void, waitingInBackoff = false): void {
    if (isAppInBackground()) {
      return
    }
    const now = Date.now()
    const burstStart = this.networkBurstStartedAt
    if (burstStart === null || now < burstStart || now - burstStart >= NETWORK_HINT_QUIET_MS) {
      this.startNetworkBurst(now, retry)
    } else if (!this.networkFollowUpUsed && !this.isDormant()) {
      // Allow one follow-up for a second hint in the burst, shifting any pending follow-up to 4s after it.
      this.networkFollowUpUsed = true
      this.armNetworkFollowUp(retry)
    } else if (
      waitingInBackoff &&
      this.networkFollowUpTimer === null &&
      this.networkTrailingTimer === null &&
      !this.isDormant()
    ) {
      // Hold at most one trailing retry at the fixed burst boundary so a later Tailscale toggle is not locked out.
      this.networkTrailingTimer = setTimeout(
        () => {
          this.networkTrailingTimer = null
          if (!isAppInBackground() && !this.isDormant()) {
            this.startNetworkBurst(Date.now(), retry)
          }
        },
        Math.max(0, NETWORK_HINT_QUIET_MS - (now - burstStart))
      )
    }
  }

  noteAppResume(fromBackoff: boolean): void {
    // A network callback can start the dial before resume. Cold Tailnet hosts still need to reach dormancy.
    if (this.connectedOnce || (!this.options.tailnetEndpoint && fromBackoff)) {
      this.attempt = 0
    }
    if (!this.isDormant()) {
      this.networkBurstStartedAt = null
      this.networkFollowUpUsed = false
      this.clearNetworkTimers()
    }
  }

  redialNow(reason: ForegroundNudgeReason, followUp: boolean): void {
    this.clearBackoff()
    const firstNetworkHint = reason === 'network-change' && !followUp
    this.expeditedDial = firstNetworkHint ? 'first-network-hint' : 'other'
    if (reason === 'app-resume' && this.isDormant()) {
      this.lastDormantResumeAt = Date.now()
    }
    this.options.openConnection()
  }

  cancel(): void {
    this.networkBurstStartedAt = null
    this.clearBackoff()
    this.clearNetworkTimers()
  }

  private startNetworkBurst(now: number, retry: (followUp: boolean) => void): void {
    this.networkBurstStartedAt = now
    this.clearNetworkTimers()
    this.networkFollowUpUsed = false
    retry(false)
    // A single deduplicated network-change hint still gets one 4s follow-up if the new path is not ready yet.
    if (this.networkBurstStartedAt === now && !isAppInBackground() && !this.isDormant()) {
      this.armNetworkFollowUp(retry)
    }
  }

  private armNetworkFollowUp(retry: (followUp: boolean) => void): void {
    if (this.networkFollowUpTimer) {
      clearTimeout(this.networkFollowUpTimer)
    }
    this.networkFollowUpTimer = setTimeout(() => {
      this.networkFollowUpTimer = null
      if (!isAppInBackground() && !this.isDormant()) {
        retry(true)
      }
    }, NETWORK_FOLLOW_UP_STALE_DIAL_AGE_MS)
  }

  private clearBackoff(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private armBackoff(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      if (isAppInBackground()) {
        // Stay parked without spinning a background timer until app-resume calls redialNow().
        return
      }
      // Leave a quiet period for WireGuard to release packets staged for an offline peer.
      if (this.isDormant() && isAppOutsideForeground()) {
        this.armBackoff(delayMs)
      } else {
        this.options.openConnection()
      }
    }, delayMs)
  }

  private clearNetworkTimers(): void {
    if (this.networkFollowUpTimer) {
      clearTimeout(this.networkFollowUpTimer)
      this.networkFollowUpTimer = null
    }
    if (this.networkTrailingTimer) {
      clearTimeout(this.networkTrailingTimer)
      this.networkTrailingTimer = null
    }
  }
}
