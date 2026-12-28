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

/** Timer drift per tick, given the time and the process's cumulative CPU ms at each tick; tick returns the delay to the next one. */
export function createEventLoopStallSummary(
  startedAt: number,
  options: EventLoopStallSummaryOptions,
  report: (window: EventLoopStallWindow, now: number) => void,
  startedWallAt?: number
): {
  tick: (now: number, cpuMs?: number, wallNow?: number) => number
  pause: () => void
  resume: (now: number, cpuMs?: number, wallNow?: number) => void
} {
  let lastTick = startedAt
  let lastWallMs: number | null = startedWallAt ?? null
  let lastCpuMs: number | null = null
  let lastSuspendCount = options.power?.suspendCount() ?? 0
  let intervalMs = options.tickMs
  let quietSince = startedAt
  let windowStart = startedAt
  let windowCpuMs = 0
  let paused = false
  let maxGapMs = 0
  let maxGapCpuMs = 0
  let stallsSeen = 0
  let stalledMsSeen = 0
  let uncountedMaxGapMs = 0
  let idleTickMaxCpuMs = 0
  let longGapStartedAtMs: number | undefined
  let longGapSyncCall: SyncCallRecord | undefined
  let maxGapWallDriftMs: number | undefined
  let maxGapSleepOverlap: boolean | undefined
  let maxGapSuspendsSinceLastTick: number | undefined
  let pendingRecheck: { tickStartMs: number; tickEndMs: number; endSuspendCount: number } | null =
    null
  let deferredFlushAtMs: number | null = null
  const resetWindow = (nextWindowStart: number): void => {
    windowStart = nextWindowStart
    windowCpuMs = 0
    maxGapMs = 0
    maxGapCpuMs = 0
    stallsSeen = 0
    stalledMsSeen = 0
    uncountedMaxGapMs = 0
    idleTickMaxCpuMs = 0
    longGapStartedAtMs = undefined
    longGapSyncCall = undefined
    maxGapWallDriftMs = undefined
    maxGapSleepOverlap = undefined
    maxGapSuspendsSinceLastTick = undefined
    pendingRecheck = null
    deferredFlushAtMs = null
    options.onWindowReset?.()
  }
  const emitWindow = (endMs: number): void => {
    report(
      {
        windowMs: Math.round(endMs - windowStart),
        maxGapMs: Math.round(maxGapMs),
        maxGapCpuMs: Math.round(maxGapCpuMs),
        stallsSeen,
        stalledMsSeen: Math.round(stalledMsSeen),
        cpuMs: Math.round(windowCpuMs),
        uncountedMaxGapMs: Math.round(uncountedMaxGapMs),
        idleTickMaxCpuMs: Math.round(idleTickMaxCpuMs),
        ...(longGapStartedAtMs === undefined ? {} : { longGapStartedAtMs }),
        ...(longGapSyncCall ? { longGapSyncCall } : {}),
        ...(maxGapWallDriftMs === undefined
          ? {}
          : { maxGapWallDriftMs: Math.round(maxGapWallDriftMs) }),
        ...(maxGapSleepOverlap === undefined ? {} : { maxGapSleepOverlap }),
        ...(maxGapSuspendsSinceLastTick === undefined
          ? {}
          : { suspendsSinceLastTick: maxGapSuspendsSinceLastTick })
      },
      endMs
    )
  }
  // The first tick measures a gap too: only calls running past its due time count.
  options.syncCalls?.reset(startedAt + intervalMs)
  return {
    tick: (now, cpuMs = 0, wallNow) => {
      const tickStartMs = lastTick
      const elapsedMs = now - tickStartMs
      const gap = elapsedMs - intervalMs
      const wallDriftMs =
        wallNow !== undefined && lastWallMs !== null ? wallNow - lastWallMs - elapsedMs : undefined
      const currentSuspendCount = options.power?.suspendCount() ?? 0
      const powerTimestamps = options.power?.timestamps()
      // Re-check one tick after a new worst gap so a suspend queued right behind it still tags it.
      if (pendingRecheck !== null && options.power) {
        const recheckEndMs = pendingRecheck.tickEndMs + LATE_SUSPEND_GRACE_MS
        const lateOverlap =
          powerTimestamps !== undefined &&
          overlapsPowerPeriod(pendingRecheck.tickStartMs, recheckEndMs, powerTimestamps)
        const lateSuspends = Math.max(0, currentSuspendCount - pendingRecheck.endSuspendCount)
        if (lateOverlap) {
          maxGapSleepOverlap = true
          if (lateSuspends > 0) {
            maxGapSuspendsSinceLastTick = (maxGapSuspendsSinceLastTick ?? 0) + lateSuspends
          }
        }
        pendingRecheck = null
      }
      // Flush a window held 1 tick for recheck before applying the current tick to the next window.
      if (deferredFlushAtMs !== null) {
        if (!options.canReport || options.canReport()) {
          const flushEndMs = deferredFlushAtMs
          emitWindow(flushEndMs)
          resetWindow(flushEndMs)
        } else {
          deferredFlushAtMs = null
        }
      }
      const suspendsDelta = options.power
        ? Math.max(0, currentSuspendCount - lastSuspendCount)
        : undefined
      const tickCpuMs = lastCpuMs === null ? 0 : Math.max(0, cpuMs - lastCpuMs)
      if (!paused && intervalMs !== options.tickMs && tickCpuMs > idleTickMaxCpuMs) {
        idleTickMaxCpuMs = tickCpuMs
      }
      if (tickCpuMs >= elapsedMs * BUSY_CPU_SHARE || gap >= options.reportableMaxGapMs) {
        quietSince = now
      }
      intervalMs =
        options.idle && now - quietSince >= options.idle.afterMs
          ? options.idle.tickMs
          : options.tickMs
      lastTick = now
      if (wallNow !== undefined) {
        lastWallMs = wallNow
      }
      lastCpuMs = cpuMs
      lastSuspendCount = currentSuspendCount
      windowCpuMs += tickCpuMs
      // Elapsed, not gap: a long idle tick must not shrink a missed sleep under the cap.
      const counted = !paused && elapsedMs < (options.maxCountedGapMs ?? Infinity)
      const recordGapDiagnostics = (): void => {
        maxGapWallDriftMs = wallDriftMs
        if (options.power) {
          maxGapSuspendsSinceLastTick = suspendsDelta ?? 0
          maxGapSleepOverlap =
            (suspendsDelta ?? 0) > 0 ||
            (powerTimestamps ? overlapsPowerPeriod(tickStartMs, now, powerTimestamps) : false)
          pendingRecheck = { tickStartMs, tickEndMs: now, endSuspendCount: currentSuspendCount }
        }
      }
      if (!paused && !counted && gap > uncountedMaxGapMs) {
        uncountedMaxGapMs = gap
        if (maxGapMs === 0) {
          recordGapDiagnostics()
        }
      }
      if (counted && gap > maxGapMs) {
        maxGapMs = gap
        maxGapCpuMs = tickCpuMs
        recordGapDiagnostics()
        if (gap >= LONG_GAP_MS) {
          // The previous tick reset the record to calls running past this tick's due time.
          longGapSyncCall = options.syncCalls?.longest() ?? undefined
          longGapStartedAtMs = now - gap
        }
      }
      options.syncCalls?.reset(now + intervalMs)
      if (counted && gap >= STALL_MS) {
        stallsSeen += 1
        stalledMsSeen += gap
      }
      if (now - windowStart < options.windowMs) {
        return intervalMs
      }
      if (
        maxGapMs >= options.reportableMaxGapMs ||
        idleTickMaxCpuMs >= options.reportableMaxGapMs ||
        uncountedMaxGapMs > 0
      ) {
        if (options.canReport && !options.canReport()) {
          deferredFlushAtMs = null
          return intervalMs
        }
        // Hold flush by strictly one tick when the worst gap just landed, so a queued suspend tags it.
        if (pendingRecheck !== null) {
          deferredFlushAtMs = now
          return intervalMs
        }
        emitWindow(now)
      }
      resetWindow(now)
      return intervalMs
    },
    // System sleep stops timers without blocking the loop; never count it as a stall.
    pause: () => {
      paused = true
    },
    resume: (now, cpuMs, wallNow) => {
      paused = false
      // Calls before the suspend belong to no interval this tick will measure.
      options.syncCalls?.reset(now + intervalMs)
      lastTick = now
      if (wallNow !== undefined) {
        lastWallMs = wallNow
      }
      lastCpuMs = cpuMs ?? lastCpuMs
      if (options.power) {
        lastSuspendCount = options.power.suspendCount()
      }
    }
  }
}
