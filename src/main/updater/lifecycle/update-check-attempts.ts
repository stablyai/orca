import { writeMainThreadDiagnosticMarker } from '../../diagnostics/main-thread-churn-probe'
import { UPDATE_CHECK_SILENT_SETTLE_DELAY_MS, UPDATE_CHECK_STALL_TIMEOUT_MS } from './updater-state'

/** Identifies the one update check in flight, so late events, promises, and timers from older checks are ignored. */
export class UpdateCheckAttempts {
  private sequence = 0
  private activeAttemptId: number | null = null
  private launchedAttemptId: number | null = null
  private eventAttemptId: number | null = null
  private availableEventPendingAttemptId: number | null = null
  private stallTimer: ReturnType<typeof setTimeout> | null = null
  private silentSettleTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly onStall: () => void) {}

  get activeId(): number | null {
    return this.activeAttemptId
  }

  /** The active attempt, once electron-updater has emitted its checking event. */
  get activeEventId(): number | null {
    return this.eventAttemptId === this.activeAttemptId ? this.activeAttemptId : null
  }

  isActive(attemptId: number): boolean {
    return this.activeAttemptId === attemptId
  }

  begin(): number {
    this.finish()
    this.availableEventPendingAttemptId = null
    this.sequence += 1
    this.activeAttemptId = this.sequence
    this.armStallTimer(this.activeAttemptId)
    // Timestamp attempts to correlate recurring retry-cadence warnings (#7576).
    writeMainThreadDiagnosticMarker('updater-check-attempt')
    return this.activeAttemptId
  }

  finish(): void {
    this.activeAttemptId = null
    this.launchedAttemptId = null
    this.eventAttemptId = null
    this.clearStallTimer()
    this.clearSilentSettleTimer()
  }

  markLaunched(attemptId: number): void {
    this.launchedAttemptId = attemptId
  }

  /** False when the checking event belongs to no launched attempt. */
  markEvent(): boolean {
    if (this.activeAttemptId === null || this.launchedAttemptId !== this.activeAttemptId) {
      return false
    }
    this.eventAttemptId = this.activeAttemptId
    return true
  }

  markAvailableEventPending(attemptId: number | null): void {
    this.availableEventPendingAttemptId = attemptId
  }

  clearAvailableEventPending(attemptId: number | null): void {
    if (this.availableEventPendingAttemptId === attemptId) {
      this.availableEventPendingAttemptId = null
    }
  }

  isAvailableEventPending(attemptId: number): boolean {
    return this.availableEventPendingAttemptId === attemptId
  }

  armStallTimer(attemptId: number): void {
    this.clearStallTimer()
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null
      if (this.isActive(attemptId)) {
        this.onStall()
      }
    }, UPDATE_CHECK_STALL_TIMEOUT_MS)
  }

  rearmStallTimer(): void {
    if (this.activeAttemptId !== null) {
      this.armStallTimer(this.activeAttemptId)
    }
  }

  settleAfterGrace(attemptId: number, settle: () => void): void {
    if (!this.isActive(attemptId)) {
      return
    }
    this.clearSilentSettleTimer()
    // Promise resolution may precede the terminal event; allow a grace period before unsticking silent checks.
    this.silentSettleTimer = setTimeout(() => {
      this.silentSettleTimer = null
      settle()
    }, UPDATE_CHECK_SILENT_SETTLE_DELAY_MS)
  }

  private clearStallTimer(): void {
    if (this.stallTimer) {
      clearTimeout(this.stallTimer)
      this.stallTimer = null
    }
  }

  private clearSilentSettleTimer(): void {
    if (this.silentSettleTimer) {
      clearTimeout(this.silentSettleTimer)
      this.silentSettleTimer = null
    }
  }
}
