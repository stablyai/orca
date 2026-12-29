import type { SystemPowerTimestamps } from '../power/system-power-lifecycle'
import type { SyncCallRecord } from './main-sync-calls'

/** Below this share of main-thread CPU since the last tick, main counts as quiet. */
const BUSY_CPU_SHARE = 0.01
/** Input, IPC and browser page loads all wait on a gap this long. */
const STALL_MS = 250
/** A gap this long is a beachball: name when it began and the sync disk call that held main. */
const LONG_GAP_MS = 1_000
/** Queued suspend/resume callbacks fire right after the blocked tick returns; later sleeps belong to their own tick. */
const LATE_SUSPEND_GRACE_MS = 50

/** Timer drift only sees blocking that overlaps a tick, so counts are lower bounds; gaps over ~2 busy ticks always count. */
export type EventLoopStallWindow = {
  windowMs: number
  maxGapMs: number
  /** Main-thread CPU over the tick with the worst gap: near the gap means main was busy, far below it starved or throttled. */
  maxGapCpuMs: number
  stallsSeen: number
  stalledMsSeen: number
  /** Main-thread CPU over the window. */
  cpuMs: number
  /** Longest gap past maxCountedGapMs: a missed sleep event, or a freeze too long to count as a stall. */
  uncountedMaxGapMs: number
  /** Most main-thread CPU within one idle tick: a stall there shows up only here unless it overlapped the tick. */
  idleTickMaxCpuMs: number
  /** Lowest process RSS seen on any tick in the window: tiny next to committed memory points at trimmed, paged-out pages. */
  minRssBytes?: number
  /** Process RSS on the tick whose gap was worst. */
  rssBytesAtMaxGap?: number
  /** For a worst gap of LONG_GAP_MS or more: when it began, on the tick clock. */
  longGapStartedAtMs?: number
  /** The longest synchronous disk call main entered during that gap, when one was recorded. */
  longGapSyncCall?: SyncCallRecord
  /** Wall-clock minus monotonic elapsed ms on the worst gap tick; large positive values indicate sleep on macOS/Linux. */
  maxGapWallDriftMs?: number
  /** True when the worst gap overlapped a system suspend/resume event, including one delivered on the next tick. */
  maxGapSleepOverlap?: boolean
  /** System suspend count delta across the worst gap tick and its 1-tick late-suspend recheck. */
  suspendsSinceLastTick?: number
}

export type EventLoopPowerSource = {
  suspendCount: () => number
  timestamps: () => SystemPowerTimestamps
}

export type EventLoopIdleTicks = {
  /** Quiet for this long (no busy or late tick) before ticking at tickMs. */
  afterMs: number
  tickMs: number
}

export type EventLoopStallSummaryOptions = {
  tickMs: number
  /** Unset keeps tickMs throughout; any busy or late tick returns to it. */
  idle?: EventLoopIdleTicks
  windowMs: number
  reportableMaxGapMs: number
  /** Longer gaps are treated as sleep and not counted; unset counts every gap. */
  maxCountedGapMs?: number
  /** False keeps a reportable window open, e.g. while startup has no trace sink yet. */
  canReport?: () => boolean
  /** The sync call that ran longest past the due time each tick passes to reset. */
  syncCalls?: { longest: () => SyncCallRecord | null; reset: (nextTickDueAtMs: number) => void }
  /** System power counters and event timestamps used to tag sleep-overlapping gaps. */
  power?: EventLoopPowerSource
  /** Called at every window boundary (including quiet windows) so per-window deltas stay scoped. */
  onWindowReset?: () => void
}

function overlapsPowerPeriod(
  startMs: number,
  endMs: number,
  timestamps: SystemPowerTimestamps
): boolean {
  const { lastSuspendAtMs, lastResumeAtMs } = timestamps
  if (lastSuspendAtMs !== null) {
    const periodEnd =
      lastResumeAtMs !== null && lastResumeAtMs >= lastSuspendAtMs ? lastResumeAtMs : Infinity
    if (lastSuspendAtMs <= endMs && periodEnd >= startMs) {
      return true
    }
  }
  if (lastResumeAtMs !== null && lastResumeAtMs >= startMs && lastResumeAtMs <= endMs) {
    return true
  }
  return false
}

type PowerReading = { suspendCount: number; timestamps: SystemPowerTimestamps }

type TimerGap = { startMs: number; endMs: number; wallDriftMs?: number; suspends: number }

/** What the open window has measured so far, not yet rounded. */
type OpenWindow = Omit<EventLoopStallWindow, 'windowMs'> & {
  startedAtMs: number
  /** Set for one tick after a new worst gap: a suspend queued right behind it still tags it. */
  recheck?: { startMs: number; endMs: number; suspendCount: number }
  /** When a window that waits for that recheck ended. */
  heldSinceMs?: number
}

function openWindow(startedAtMs: number): OpenWindow {
  return {
    startedAtMs,
    maxGapMs: 0,
    maxGapCpuMs: 0,
    stallsSeen: 0,
    stalledMsSeen: 0,
    cpuMs: 0,
    uncountedMaxGapMs: 0,
    idleTickMaxCpuMs: 0
  }
}

function describeWorstGap(window: OpenWindow, gap: TimerGap, power: PowerReading | null): void {
  window.maxGapWallDriftMs = gap.wallDriftMs
  if (power) {
    window.suspendsSinceLastTick = gap.suspends
    window.maxGapSleepOverlap =
      gap.suspends > 0 || overlapsPowerPeriod(gap.startMs, gap.endMs, power.timestamps)
    window.recheck = {
      startMs: gap.startMs,
      endMs: gap.endMs,
      suspendCount: power.suspendCount
    }
  }
}

function recheckWorstGap(window: OpenWindow, power: PowerReading): void {
  const { recheck } = window
  if (!recheck) {
    return
  }
  window.recheck = undefined
  const endMs = recheck.endMs + LATE_SUSPEND_GRACE_MS
  if (overlapsPowerPeriod(recheck.startMs, endMs, power.timestamps)) {
    window.maxGapSleepOverlap = true
    window.suspendsSinceLastTick =
      (window.suspendsSinceLastTick ?? 0) + Math.max(0, power.suspendCount - recheck.suspendCount)
  }
}

function closedWindow(window: OpenWindow, endMs: number): EventLoopStallWindow {
  const { longGapStartedAtMs, longGapSyncCall, maxGapWallDriftMs, minRssBytes, rssBytesAtMaxGap } =
    window
  const { maxGapSleepOverlap, suspendsSinceLastTick } = window
  return {
    windowMs: Math.round(endMs - window.startedAtMs),
    maxGapMs: Math.round(window.maxGapMs),
    maxGapCpuMs: Math.round(window.maxGapCpuMs),
    stallsSeen: window.stallsSeen,
    stalledMsSeen: Math.round(window.stalledMsSeen),
    cpuMs: Math.round(window.cpuMs),
    uncountedMaxGapMs: Math.round(window.uncountedMaxGapMs),
    idleTickMaxCpuMs: Math.round(window.idleTickMaxCpuMs),
    ...(minRssBytes === undefined ? {} : { minRssBytes }),
    ...(rssBytesAtMaxGap === undefined ? {} : { rssBytesAtMaxGap }),
    ...(longGapStartedAtMs === undefined ? {} : { longGapStartedAtMs }),
    ...(longGapSyncCall ? { longGapSyncCall } : {}),
    ...(maxGapWallDriftMs === undefined
      ? {}
      : { maxGapWallDriftMs: Math.round(maxGapWallDriftMs) }),
    ...(maxGapSleepOverlap === undefined ? {} : { maxGapSleepOverlap }),
    ...(suspendsSinceLastTick === undefined ? {} : { suspendsSinceLastTick })
  }
}

/** Timer drift per tick, given the time, the process's cumulative CPU ms and its RSS at each tick; tick returns the delay to the next one. */
export function createEventLoopStallSummary(
  startedAt: number,
  options: EventLoopStallSummaryOptions,
  report: (window: EventLoopStallWindow, now: number) => void,
  startedWallAt?: number
): {
  tick: (now: number, cpuMs?: number, wallNow?: number, rssBytes?: number) => number
  pause: () => void
  resume: (now: number, cpuMs?: number, wallNow?: number) => void
} {
  const { power, syncCalls, idle, tickMs, reportableMaxGapMs } = options
  let lastTick = startedAt
  let lastWallMs = startedWallAt
  let lastCpuMs: number | undefined
  let lastSuspendCount = power?.suspendCount() ?? 0
  let intervalMs = tickMs
  let quietSince = startedAt
  let paused = false
  let window = openWindow(startedAt)

  const canReport = (): boolean => !options.canReport || options.canReport()
  const startNextWindow = (startMs: number): void => {
    window = openWindow(startMs)
    options.onWindowReset?.()
  }

  const measureGap = (
    gap: TimerGap,
    cpuMs: number,
    reading: PowerReading | null,
    rssBytes?: number
  ): void => {
    const elapsedMs = gap.endMs - gap.startMs
    const gapMs = elapsedMs - intervalMs
    // Elapsed, not gap: a long idle tick must not shrink a missed sleep under the cap.
    if (elapsedMs >= (options.maxCountedGapMs ?? Infinity)) {
      if (gapMs > window.uncountedMaxGapMs) {
        window.uncountedMaxGapMs = gapMs
        if (window.maxGapMs === 0) {
          describeWorstGap(window, gap, reading)
        }
      }
      return
    }
    if (gapMs > window.maxGapMs) {
      window.maxGapMs = gapMs
      window.maxGapCpuMs = cpuMs
      if (rssBytes !== undefined) {
        window.rssBytesAtMaxGap = rssBytes
      }
      describeWorstGap(window, gap, reading)
      if (gapMs >= LONG_GAP_MS) {
        // The previous tick reset the record to calls running past this tick's due time.
        window.longGapSyncCall = syncCalls?.longest() ?? undefined
        window.longGapStartedAtMs = gap.endMs - gapMs
      }
    }
    if (gapMs >= STALL_MS) {
      window.stallsSeen += 1
      window.stalledMsSeen += gapMs
    }
  }

  const endWindowWhenDue = (now: number): void => {
    if (now - window.startedAtMs < options.windowMs) {
      return
    }
    if (
      window.maxGapMs >= reportableMaxGapMs ||
      window.idleTickMaxCpuMs >= reportableMaxGapMs ||
      window.uncountedMaxGapMs > 0
    ) {
      if (!canReport()) {
        return
      }
      if (window.recheck) {
        window.heldSinceMs = now
        return
      }
      report(closedWindow(window, now), now)
    }
    startNextWindow(now)
  }

  // The first tick measures a gap too: only calls running past its due time count.
  syncCalls?.reset(startedAt + intervalMs)
  return {
    tick: (now, cpuMs = 0, wallNow, rssBytes) => {
      const reading = power
        ? { suspendCount: power.suspendCount(), timestamps: power.timestamps() }
        : null
      if (reading) {
        recheckWorstGap(window, reading)
      }
      // A held window ends before this tick, which belongs to the next one.
      const { heldSinceMs } = window
      if (heldSinceMs !== undefined) {
        window.heldSinceMs = undefined
        if (canReport()) {
          report(closedWindow(window, heldSinceMs), heldSinceMs)
          startNextWindow(heldSinceMs)
        }
      }

      if (
        rssBytes !== undefined &&
        (window.minRssBytes === undefined || rssBytes < window.minRssBytes)
      ) {
        window.minRssBytes = rssBytes
      }

      const elapsedMs = now - lastTick
      const tickCpuMs = lastCpuMs === undefined ? 0 : Math.max(0, cpuMs - lastCpuMs)
      window.cpuMs += tickCpuMs
      if (!paused) {
        if (intervalMs !== tickMs) {
          window.idleTickMaxCpuMs = Math.max(window.idleTickMaxCpuMs, tickCpuMs)
        }
        const gap = {
          startMs: lastTick,
          endMs: now,
          wallDriftMs:
            wallNow === undefined || lastWallMs === undefined
              ? undefined
              : wallNow - lastWallMs - elapsedMs,
          suspends: reading ? Math.max(0, reading.suspendCount - lastSuspendCount) : 0
        }
        measureGap(gap, tickCpuMs, reading, rssBytes)
      }

      if (tickCpuMs >= elapsedMs * BUSY_CPU_SHARE || elapsedMs - intervalMs >= reportableMaxGapMs) {
        quietSince = now
      }
      intervalMs = idle && now - quietSince >= idle.afterMs ? idle.tickMs : tickMs
      lastTick = now
      lastWallMs = wallNow ?? lastWallMs
      lastCpuMs = cpuMs
      lastSuspendCount = reading?.suspendCount ?? 0
      syncCalls?.reset(now + intervalMs)
      endWindowWhenDue(now)
      return intervalMs
    },
    // System sleep stops timers without blocking the loop; never count it as a stall.
    pause: () => {
      paused = true
    },
    resume: (now, cpuMs, wallNow) => {
      paused = false
      // Calls before the suspend belong to no interval this tick will measure.
      syncCalls?.reset(now + intervalMs)
      lastTick = now
      lastWallMs = wallNow ?? lastWallMs
      lastCpuMs = cpuMs ?? lastCpuMs
      lastSuspendCount = power?.suspendCount() ?? lastSuspendCount
    }
  }
}
