import type { ActiveReadings } from './active-readings'
import type { AntigravityUsage } from './antigravity-usage'
import type { FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { CodebuddyLane } from './service-codebuddy-lane'
import type { SharedFetchQueue } from './shared-fetch-queue'
import type { UsagePolling } from './usage-polling'
import type { UsageRefreshPlan } from './usage-refresh-plan'

/** Applies providers turning on or off, from settings or from a paired client coming and going. */
export class ProviderEnablement {
  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      queue: SharedFetchQueue
      antigravity: AntigravityUsage
      codebuddy: CodebuddyLane
      plan: UsageRefreshPlan
      polling: UsagePolling
    }
  ) {}

  reconcile(options: { triggerRefresh?: boolean; queueKimiWhileFetching?: boolean } = {}): {
    reEnabled: boolean
    sharedReEnabled: boolean
  } {
    const { gate, readings, backoff, queue, antigravity, polling, plan } = this.deps
    const res = gate.reconcileState(readings.current, (p) => {
      backoff.streaks[p] = 0
      if (p === 'kimi') {
        queue.dropMissingKimi()
      } else if (p === 'antigravity') {
        antigravity.suspend()
      }
    })
    if (res.stateChanged) {
      readings.update(res.nextState)
    }
    polling.sync()
    if (polling.isWatched()) {
      const now = Date.now()
      const trigger = options.triggerRefresh !== false
      if (res.codebuddyReEnabled) {
        void this.deps.codebuddy.fetch('resume').catch(() => {})
      }
      if (trigger && res.antigravityReEnabled) {
        polling.refreshAntigravityIfDue(now)
      }
      if (trigger && (res.sharedReEnabled || res.configuredOnlyChanged)) {
        if (queue.isFetching) {
          if (res.configuredOnlyChanged || plan.next(now).kind !== 'none') {
            queue.queueFullIfNone()
          }
        } else {
          void (res.configuredOnlyChanged ? polling.fetchAll() : polling.refreshIfWatched()).catch(
            () => {}
          )
        }
      } else if (
        !res.sharedReEnabled &&
        !res.configuredOnlyChanged &&
        res.kimiReEnabled &&
        (trigger || (options.queueKimiWhileFetching !== false && queue.isFetching)) &&
        plan.isDue('kimi', now)
      ) {
        void queue.fetchMissingKimi().catch(() => {})
      }
    }
    return res
  }

  /** Counts a paired client's usage stream so polls run without a focused window; returns its release. */
  addViewer(): () => void {
    const { gate, antigravity, queue, polling, plan } = this.deps
    const hadViewer = gate.viewers > 0
    gate.viewers += 1
    if (!hadViewer) {
      // Queue a follow-up cycle only if connecting this viewer actually re-enabled a provider.
      const { sharedReEnabled } = this.reconcile({ triggerRefresh: false })
      const now = Date.now()
      const unwinding = antigravity.lane.isFetching && antigravity.lane.inFlightAborted
      if (queue.isFetching) {
        polling.refreshAntigravityIfDue(now)
      } else if (unwinding && plan.isDue('antigravity', now)) {
        antigravity.lane.queued ??= { force: false }
      }
      if (sharedReEnabled && queue.isFetching && plan.next(now).kind !== 'none') {
        queue.queueFullIfNone()
      }
      polling.sync()
    }
    let released = false
    return () => {
      if (!released) {
        released = true
        if (--gate.viewers === 0) {
          this.reconcile({ queueKimiWhileFetching: false })
        }
      }
    }
  }
}
