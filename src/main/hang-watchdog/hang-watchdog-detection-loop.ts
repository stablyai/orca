export type HangWatchdogDetectionLoopConfig = {
  timeoutMs: number
  checkIntervalMs: number
  /** Earlier tier for beachballs that recover before `timeoutMs`; omit to detect hangs only. */
  stallMs?: number
  now: () => number
  /** Monotonic clock that pauses during OS sleep (`performance.now()` on Linux); omit elsewhere. */
  monotonicNow?: () => number
  /** Power-receipt sleep check for platforms without a sleep-pausing monotonic clock (darwin). */
  wasSuspendedSince?: (sinceMs: number) => boolean
  /** Returns false when the silence was the machine's (a suspend), which restarts the stall clock. */
  onHangDetected: (unresponsiveMs: number) => boolean | void
  /** Returns false when the silence was the machine's (a suspend), which restarts the stall clock. */
  onStallDetected?: (unresponsiveMs: number) => boolean
  /** Heartbeats resumed after a detected stall or hang — the main thread was stalled, not deadlocked. */
  onHangResolved: (unresponsiveMs: number) => void
  /** Heartbeats resumed after a stall no tick saw; its evidence can only be gathered afterwards. */
  onStallMissed?: (unresponsiveMs: number, startedAt: number) => void
  /** A sleep interrupted a detected stall; its silence after this point belongs to the machine. */
  onStallEndedBySleep?: (gapMs: number) => void
  onWatchdogGap?: (gapMs: number, startedAt: number) => void
}

export type HangWatchdogDetectionLoop = {
  recordHeartbeat: () => void
  tick: () => void
}

export function createHangWatchdogDetectionLoop(
  config: HangWatchdogDetectionLoopConfig
): HangWatchdogDetectionLoop {
  const sleepGapMs = config.checkIntervalMs * 3
  const stallMs =
    config.stallMs !== undefined && config.stallMs < config.timeoutMs ? config.stallMs : null
  let lastHeartbeatAt = config.now()
  let lastTickAt = config.now()
  let lastTickMonotonic = config.monotonicNow?.() ?? null
  let detected: 'stall' | 'hang' | null = null
  // A heartbeat received while the tick was overdue came after the wake; the overdue tick keeps it.
  let wokeHeartbeat = false
  const isSleepGap = (wallGap: number, monoNow: number | null, sinceMs: number): boolean => {
    if (wallGap <= sleepGapMs) {
      return false
    }
    if (lastTickMonotonic !== null && monoNow !== null) {
      return wallGap - (monoNow - lastTickMonotonic) > sleepGapMs / 2
    }
    if (config.wasSuspendedSince) {
      return config.wasSuspendedSince(sinceMs)
    }
    return true
  }
  return {
    recordHeartbeat: () => {
      const now = config.now()
      const monoNow = config.monotonicNow?.() ?? null
      const silentMs = now - lastHeartbeatAt
      const tickGap = now - lastTickAt
      const sleepGap = isSleepGap(tickGap, monoNow, lastTickAt)
      if (detected === 'stall' && sleepGap) {
        // Woke before the overdue tick: report and consume its gap first, in the tick's order, so it attaches to this stall.
        if (tickGap > config.timeoutMs) {
          config.onWatchdogGap?.(tickGap, lastTickAt)
        }
        lastTickAt = now
        lastTickMonotonic = monoNow
        detected = null
        config.onStallEndedBySleep?.(tickGap)
      } else {
        if (detected) {
          detected = null
          config.onHangResolved(silentMs)
        } else if (stallMs !== null && silentMs > stallMs && !sleepGap) {
          // A tick-gap reset already moved lastHeartbeatAt past any sleep, so this silence was main's.
          config.onStallMissed?.(silentMs, lastHeartbeatAt)
        }
        wokeHeartbeat ||= sleepGap
      }
      lastHeartbeatAt = now
    },
    tick: () => {
      const now = config.now()
      const monoNow = config.monotonicNow?.() ?? null
      const tickGap = now - lastTickAt
      const sleepGap = isSleepGap(tickGap, monoNow, lastTickAt)
      // Advance while hung so recovery cannot be misclassified as a long system-sleep gap.
      lastTickAt = now
      lastTickMonotonic = monoNow
      if (sleepGap) {
        if (tickGap > config.timeoutMs) {
          config.onWatchdogGap?.(tickGap, now - tickGap)
        }
        if (detected === 'stall') {
          detected = null
          config.onStallEndedBySleep?.(tickGap)
        }
        // A wake heartbeat older than a sleep gap predates another sleep; it no longer marks main's start.
        if (!detected && !(wokeHeartbeat && now - lastHeartbeatAt <= sleepGapMs)) {
          lastHeartbeatAt = now
        }
        wokeHeartbeat = false
        return
      }
      wokeHeartbeat = false
      if (detected === 'hang') {
        return
      }
      const unresponsiveMs = now - lastHeartbeatAt
      if (unresponsiveMs > config.timeoutMs) {
        const previous = detected
        detected = 'hang'
        if (config.onHangDetected(unresponsiveMs) === false) {
          detected = null
          lastHeartbeatAt = now
          if (previous === 'stall') {
            config.onStallEndedBySleep?.(unresponsiveMs)
          }
        }
      } else if (!detected && stallMs !== null && unresponsiveMs > stallMs) {
        detected = 'stall'
        if (config.onStallDetected?.(unresponsiveMs) === false) {
          detected = null
          lastHeartbeatAt = now
        }
      }
    }
  }
}
