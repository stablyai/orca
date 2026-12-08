import { appendFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { hasActiveTraceSink, startSpan } from '../observability/tracer'
import { createLayoutFallbackWindowTracker } from '../../shared/workspace-layout/layout-fallback-counters'
import { subscribeSystemPowerLifecycle } from '../power/system-power-lifecycle'
import {
  describeSyncCall,
  longestSyncCall,
  recordSyncCallsOnThisThread,
  resetSyncCalls,
  type SyncCallRecord
} from './main-sync-calls'

export const EVENT_LOOP_DELAY_PROBE_ENV = 'ORCA_EVENT_LOOP_DELAY_PROBE'
/** Appended in the process's userData directory, one line per window. */
export const EVENT_LOOP_DELAY_REPORT_FILE = 'event-loop-delay.ndjson'

const RESOLUTION_MS = 10
const TICK_MS = 500
/** Below this share of main-thread CPU since the last tick, main counts as quiet. */
const BUSY_CPU_SHARE = 0.01
/** A main quiet this long ticks 4x less often; any idle-time stall of 2 s or more still overlaps a tick. */
const MAIN_IDLE_TICKS: EventLoopIdleTicks = { afterMs: 30_000, tickMs: 2_000 }
const REPORT_EVERY_TICKS = 2
/** Main's summary: one window a minute, and quieter windows write nothing. */
const MAIN_STALL_SUMMARY: EventLoopStallSummaryOptions = {
  tickMs: TICK_MS,
  windowMs: 60_000,
  reportableMaxGapMs: 100,
  // Missed sleep events (Windows clocks run on through sleep) must not read as hour-long stalls.
  maxCountedGapMs: 60_000,
  canReport: hasActiveTraceSink
}
/** Input, IPC and browser page loads all wait on a gap this long. */
const STALL_MS = 250
/** A gap this long is a beachball: name when it began and the sync disk call that held main. */
const LONG_GAP_MS = 1_000
/** Long enough to fit a SQL statement's leading clause, short enough to keep the span small. */
const SYNC_CALL_LABEL_CHARS = 160

export type EventLoopDelayWindow = {
  process: 'main' | 'orcad'
  pid: number
  /** Epoch ms at the end of the window, so a test can match it to its own phases. */
  t: number
  windowMs: number
  /** Delay beyond the sampling interval, in ms. */
  p50: number
  p99: number
  max: number
  samples: number
}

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
  /** Called at every window boundary (including quiet windows) so per-window deltas stay scoped. */
  onWindowReset?: () => void
}

export function isEventLoopDelayProbeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ORCA_E2E_USER_DATA_DIR) || env[EVENT_LOOP_DELAY_PROBE_ENV] === '1'
}

/** Timer drift per tick, given the time and the process's cumulative CPU ms at each tick; tick returns the delay to the next one. */
export function createEventLoopStallSummary(
  startedAt: number,
  options: EventLoopStallSummaryOptions,
  report: (window: EventLoopStallWindow, now: number) => void
): {
  tick: (now: number, cpuMs?: number) => number
  pause: () => void
  resume: (now: number, cpuMs?: number) => void
} {
  let lastTick = startedAt
  let lastCpuMs: number | null = null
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
  // The first tick measures a gap too: only calls running past its due time count.
  options.syncCalls?.reset(startedAt + intervalMs)
  return {
    tick: (now, cpuMs = 0) => {
      const elapsedMs = now - lastTick
      const gap = elapsedMs - intervalMs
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
      lastCpuMs = cpuMs
      windowCpuMs += tickCpuMs
      // Elapsed, not gap: a long idle tick must not shrink a missed sleep under the cap.
      const counted = !paused && elapsedMs < (options.maxCountedGapMs ?? Infinity)
      if (!paused && !counted && gap > uncountedMaxGapMs) {
        uncountedMaxGapMs = gap
      }
      if (counted && gap > maxGapMs) {
        maxGapMs = gap
        maxGapCpuMs = tickCpuMs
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
          return intervalMs
        }
        report(
          {
            windowMs: Math.round(now - windowStart),
            maxGapMs: Math.round(maxGapMs),
            maxGapCpuMs: Math.round(maxGapCpuMs),
            stallsSeen,
            stalledMsSeen: Math.round(stalledMsSeen),
            cpuMs: Math.round(windowCpuMs),
            uncountedMaxGapMs: Math.round(uncountedMaxGapMs),
            idleTickMaxCpuMs: Math.round(idleTickMaxCpuMs),
            ...(longGapStartedAtMs === undefined ? {} : { longGapStartedAtMs }),
            ...(longGapSyncCall ? { longGapSyncCall } : {})
          },
          now
        )
      }
      windowStart = now
      windowCpuMs = 0
      maxGapMs = 0
      maxGapCpuMs = 0
      stallsSeen = 0
      stalledMsSeen = 0
      uncountedMaxGapMs = 0
      idleTickMaxCpuMs = 0
      longGapStartedAtMs = undefined
      longGapSyncCall = undefined
      options.onWindowReset?.()
      return intervalMs
    },
    // System sleep stops timers without blocking the loop; never count it as a stall.
    pause: () => {
      paused = true
    },
    resume: (now, cpuMs) => {
      paused = false
      // Calls before the suspend belong to no interval this tick will measure.
      options.syncCalls?.reset(now + intervalMs)
      lastTick = now
      lastCpuMs = cpuMs ?? lastCpuMs
    }
  }
}

function mainThreadCpuMs(): number {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1_000
}

function traceStallWindow(kind: EventLoopDelayWindow['process'], read?: () => object | undefined) {
  return (window: EventLoopStallWindow): void => {
    startSpan('eventLoop.stalls', {
      attributes: {
        'eventLoop.process': kind,
        'eventLoop.windowMs': window.windowMs,
        'eventLoop.maxGapMs': window.maxGapMs,
        'eventLoop.maxGapCpuMs': window.maxGapCpuMs,
        'eventLoop.stallsSeen': window.stallsSeen,
        'eventLoop.stalledMsSeen': window.stalledMsSeen,
        'eventLoop.cpuMs': window.cpuMs,
        'eventLoop.uncountedMaxGapMs': window.uncountedMaxGapMs,
        'eventLoop.idleTickMaxCpuMs': window.idleTickMaxCpuMs,
        ...(window.longGapStartedAtMs === undefined
          ? {}
          : {
              'eventLoop.longGapStartedAt': Math.round(
                performance.timeOrigin + window.longGapStartedAtMs
              )
            }),
        ...(window.longGapSyncCall
          ? {
              'eventLoop.longGapSyncCall': describeSyncCall(
                window.longGapSyncCall.source,
                window.longGapSyncCall.label,
                SYNC_CALL_LABEL_CHARS
              ),
              'eventLoop.longGapSyncCallMs': Math.round(window.longGapSyncCall.durationMs)
            }
          : {}),
        ...read?.(),
        // A busy machine starves main without main doing anything; Windows reports no load average.
        ...(process.platform === 'win32' ? {} : { 'host.loadAvg1m': loadavg()[0] })
      }
    }).end()
  }
}

function createDelayReport(
  processKind: EventLoopDelayWindow['process'],
  userDataPath: string,
  startedAt: number
): (now: number) => void {
  const file = join(userDataPath, EVENT_LOOP_DELAY_REPORT_FILE)
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  histogram.enable()
  // The histogram records the whole interval between samples; subtract it to get the delay.
  const delayMs = (ns: number): number =>
    Math.round(Math.max(0, ns / 1e6 - RESOLUTION_MS) * 100) / 100
  let lastReport = startedAt
  let ticks = 0
  return (now) => {
    ticks += 1
    if (ticks % REPORT_EVERY_TICKS !== 0) {
      return
    }
    const windowMs = Math.round(now - lastReport)
    lastReport = now
    const report: EventLoopDelayWindow = {
      process: processKind,
      pid: process.pid,
      t: Date.now(),
      windowMs,
      p50: delayMs(histogram.percentile(50)),
      p99: delayMs(histogram.percentile(99)),
      max: delayMs(histogram.max),
      samples: histogram.count
    }
    histogram.reset()
    appendFile(file, `${JSON.stringify(report)}\n`).catch((error: unknown) => {
      console.warn('[event-loop-delay] could not append the report', error)
    })
  }
}

/**
 * Main always traces a once-a-minute stall summary so a support capture shows main stalls;
 * the per-second histogram file stays opt-in for perf runs and keeps a fixed tick.
 */
export function startEventLoopDelayProbe(
  processKind: EventLoopDelayWindow['process'],
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  const startedAt = performance.now()
  const delayReport = isEventLoopDelayProbeEnabled(env)
    ? createDelayReport(processKind, userDataPath, startedAt)
    : null
  const fallbacks = processKind === 'main' ? createLayoutFallbackWindowTracker() : null
  const stallSummary =
    processKind === 'main'
      ? createEventLoopStallSummary(
          startedAt,
          {
            ...MAIN_STALL_SUMMARY,
            ...(delayReport ? {} : { idle: MAIN_IDLE_TICKS }),
            syncCalls: { longest: longestSyncCall, reset: resetSyncCalls },
            onWindowReset: fallbacks?.reset
          },
          traceStallWindow(processKind, fallbacks?.readSpanAttributes)
        )
      : null
  if (!delayReport && !stallSummary) {
    return
  }
  if (stallSummary) {
    recordSyncCallsOnThisThread(true)
    subscribeSystemPowerLifecycle({
      onSuspend: stallSummary.pause,
      onResume: () => stallSummary.resume(performance.now(), mainThreadCpuMs())
    })
  }
  const schedule = (delayMs: number): void => {
    setTimeout(() => {
      const now = performance.now()
      const nextDelayMs = stallSummary?.tick(now, mainThreadCpuMs()) ?? TICK_MS
      delayReport?.(now)
      schedule(nextDelayMs)
    }, delayMs).unref?.()
  }
  schedule(TICK_MS)
}
