import {
  HIDDEN_OUTPUT_RESTORE_BUSY_HOST_WAIT_MS,
  HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MAX,
  HIDDEN_OUTPUT_RESTORE_LOCAL_GATE_MAX_ATTEMPTS,
  HIDDEN_OUTPUT_RESTORE_REARM_MAX,
  HIDDEN_OUTPUT_RESTORE_REMOTE_OUTCOME_MAX_ATTEMPTS
} from './hidden-output-restore-limits'

/** How many failed attempts one PTY stream's restore may still spend before the loss is disclosed. */
export class HiddenOutputRestoreBudget {
  private deferredRetries = 0
  private hostRefusals = 0
  private localRefusals = 0
  private quietRearms = 0
  private busySince: number | null = null
  private lastAskSent = false

  spendDeferredRetry(): boolean {
    if (this.deferredRetries >= HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MAX) {
      return false
    }
    this.deferredRetries += 1
    return true
  }

  resetDeferredRetries(): void {
    this.deferredRetries = 0
    this.busySince = null
  }

  /** Whether a busy host may be asked again; its refusals are bounded by time, not by count. */
  mayWaitForBusyHost(): boolean {
    this.busySince ??= Date.now()
    return Date.now() - this.busySince < HIDDEN_OUTPUT_RESTORE_BUSY_HOST_WAIT_MS
  }

  /** Charges one unanswered snapshot request; true when that source's budget is gone. */
  chargeRefusal(source: 'host' | 'local'): boolean {
    if (source === 'host') {
      this.hostRefusals += 1
      return this.hostRefusals >= HIDDEN_OUTPUT_RESTORE_REMOTE_OUTCOME_MAX_ATTEMPTS
    }
    this.localRefusals += 1
    return this.localRefusals >= HIDDEN_OUTPUT_RESTORE_LOCAL_GATE_MAX_ATTEMPTS
  }

  /** The number of this quiet re-arm, spent instead of the loss banner; null when none are left. */
  spendQuietRearm(): number | null {
    if (this.quietRearms >= HIDDEN_OUTPUT_RESTORE_REARM_MAX) {
      // Reset after a disclosed stall so one outage cannot make every later unverifiable snapshot immediately banner.
      this.quietRearms = 0
      return null
    }
    this.quietRearms += 1
    return this.quietRearms
  }

  noteLastAskSent(): void {
    this.lastAskSent = true
  }

  /** Each loss gets one ask after it was given up; returns whether this one had it. */
  endLastAsk(): boolean {
    const sent = this.lastAskSent
    this.lastAskSent = false
    return sent
  }

  reset(): void {
    this.deferredRetries = 0
    this.hostRefusals = 0
    this.localRefusals = 0
    this.quietRearms = 0
    this.busySince = null
    this.lastAskSent = false
  }
}
