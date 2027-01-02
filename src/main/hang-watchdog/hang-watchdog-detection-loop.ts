type HangWatchdogDetectionLoopConfig = {
  timeoutMs: number
  checkIntervalMs: number
  /** Earlier tier for beachballs that recover before `timeoutMs`; omit to detect hangs only. */
  stallMs?: number
  now: () => number
  /** Monotonic clock that pauses during OS sleep (`performance.now()` on Linux); omit elsewhere. */
  monotonicNow?: () => number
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
  onUnansweredLateChecks?: (silentMs: number, startedAt: number) => void
}

type HangWatchdogDetectionLoop = {
  recordHeartbeat: () => void
  tick: () => void
  restartLateChecks: () => void
  runBlocked: (fn: () => void) => void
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
  // End of the first of several unanswered late checks in a row, as that one may be a sleep; Infinity once reported.
  let lateSince: number | null = null
  const isSleepGap = (wallGap: number, monoNow: number | null): boolean => {
    if (wallGap <= sleepGapMs) {
      return false
    }
    if (lastTickMonotonic !== null && monoNow !== null) {
      return wallGap - (monoNow - lastTickMonotonic) > sleepGapMs / 2
    }
    return true
  }
  return {
    restartLateChecks: () => {
      lateSince = null
    },
    runBlocked: (fn) => {
      const wallBefore = config.now()
      const monoBefore = config.monotonicNow?.() ?? null
      try {
        fn()
      } finally {
        const wallMs = Math.max(0, config.now() - wallBefore)
        const monoNow = config.monotonicNow?.() ?? null
        const monoMs =
          monoBefore !== null && monoNow !== null ? Math.max(0, monoNow - monoBefore) : null
        const blockedMs = monoMs !== null ? Math.min(wallMs, monoMs) : wallMs
        lastHeartbeatAt += blockedMs
        lateSince = lateSince === null ? null : lateSince + blockedMs
        lastTickAt += blockedMs
        if (lastTickMonotonic !== null) {
          lastTickMonotonic += blockedMs
        }
      }
    },
    recordHeartbeat: () => {
      const now = config.now()
      const monoNow = config.monotonicNow?.() ?? null
      const previousHeartbeatAt = lastHeartbeatAt
      const silentMs = now - previousHeartbeatAt
      const previousTickAt = lastTickAt
      const tickGap = now - previousTickAt
      const sleepGap = isSleepGap(tickGap, monoNow)
      lastHeartbeatAt = now
      lateSince = null
      if (detected === 'stall' && sleepGap) {
        // Woke before the overdue tick: report and consume its gap first, in the tick's order, so it attaches to this stall.
        lastTickAt = now
        lastTickMonotonic = monoNow
        detected = null
        if (tickGap > config.timeoutMs) {
          config.onWatchdogGap?.(tickGap, previousTickAt)
        }
        config.onStallEndedBySleep?.(tickGap)
      } else {
        wokeHeartbeat ||= sleepGap
        if (detected) {
          detected = null
          config.onHangResolved(silentMs)
        } else if (stallMs !== null && silentMs > stallMs && !sleepGap) {
          // A tick-gap reset already moved lastHeartbeatAt past any sleep, so this silence was main's.
          config.onStallMissed?.(silentMs, previousHeartbeatAt)
        }
      }
    },
    tick: () => {
      const now = config.now()
      const monoNow = config.monotonicNow?.() ?? null
      const tickGap = now - lastTickAt
      const sleepGap = isSleepGap(tickGap, monoNow)
      // Advance while hung so recovery cannot be misclassified as a long system-sleep gap.
      lastTickAt = now
      lastTickMonotonic = monoNow
      if (sleepGap) {
        const endedStall = detected === 'stall'
        if (endedStall) {
          detected = null
        }
        // A wake heartbeat older than a sleep gap predates another sleep; it no longer marks main's start.
        if (!detected && !(wokeHeartbeat && now - lastHeartbeatAt <= sleepGapMs)) {
          lastHeartbeatAt = now
        }
        const answered = wokeHeartbeat
        wokeHeartbeat = false
        if (tickGap > config.timeoutMs) {
          lateSince = lateSince === Infinity ? lateSince : null
          config.onWatchdogGap?.(tickGap, now - tickGap)
        } else if (!detected && !answered && monoNow === null) {
          lateSince ??= now
          if (now - lateSince > config.timeoutMs) {
            config.onUnansweredLateChecks?.(now - lateSince, lateSince)
            lateSince = Infinity
          }
        }
        if (endedStall) {
          config.onStallEndedBySleep?.(tickGap)
        }
        return
      }
      wokeHeartbeat = false
      lateSince = lateSince === Infinity ? lateSince : null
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
