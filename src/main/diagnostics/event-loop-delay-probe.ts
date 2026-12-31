import { appendFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setBeforeObservabilityShutdown } from '../observability/index'
import { setSlowRpcEventLoopGapReader } from '../observability/slow-rpc-trace'
import { hasActiveTraceSink, startSpan } from '../observability/tracer'
import { createLayoutFallbackWindowTracker } from '#shared/workspace-layout/layout-fallback-counters'
import {
  getSystemPowerTimestamps,
  subscribeSystemPowerLifecycle,
  systemSuspendCount
} from '../power/system-power-lifecycle'
import {
  createEventLoopStallSummary,
  type EventLoopIdleTicks,
  type EventLoopStallSummaryOptions,
  type EventLoopStallWindow
} from './event-loop-stall-summary'
import {
  describeSyncCall,
  longestSyncCall,
  recordSyncCallsOnThisThread,
  resetSyncCalls
} from './main-sync-calls'

export { createEventLoopStallSummary }

const EVENT_LOOP_DELAY_PROBE_ENV = 'ORCA_EVENT_LOOP_DELAY_PROBE'
/** Appended in the process's userData directory, one line per window. */
export const EVENT_LOOP_DELAY_REPORT_FILE = 'event-loop-delay.ndjson'

const RESOLUTION_MS = 10
const TICK_MS = 500
/** A main quiet this long ticks 4x less often; any idle-time stall of 2 s or more still overlaps a tick. */
const MAIN_IDLE_TICKS: EventLoopIdleTicks = { afterMs: 30_000, tickMs: 2_000 }
const REPORT_EVERY_TICKS = 2
/** Main's summary: one window a minute, and quieter windows write nothing. */
const MAIN_STALL_SUMMARY: EventLoopStallSummaryOptions = {
  tickMs: TICK_MS,
  windowMs: 60_000,
  reportableMaxGapMs: 100,
  immediateReportGapMs: 2_000,
  // Missed sleep events (Windows clocks run on through sleep) must not read as hour-long stalls.
  maxCountedGapMs: 60_000,
  canReport: hasActiveTraceSink
}
const GAP_RING_SIZE = 32
const gapRing = new Float64Array(GAP_RING_SIZE * 3)
let gapRingCursor = 0
let gapRingCount = 0
let probeExpectedAtMs = 0
let activeStallFlusher: (() => void) | null = null

const isCountedGap = (gapMs: number): boolean =>
  gapMs >= MAIN_STALL_SUMMARY.reportableMaxGapMs &&
  gapMs < (MAIN_STALL_SUMMARY.maxCountedGapMs ?? 60_000)

function recordGap(startMs: number, endMs: number, gapMs: number): void {
  if (!isCountedGap(gapMs)) {
    return
  }
  const base = gapRingCursor * 3
  gapRing[base] = startMs
  gapRing[base + 1] = endMs
  gapRing[base + 2] = gapMs
  gapRingCursor = (gapRingCursor + 1) % GAP_RING_SIZE
  gapRingCount = Math.min(gapRingCount + 1, GAP_RING_SIZE)
}

/** Longest recorded or currently overdue event-loop gap overlapping `[startMs, endMs]`. */
export function maxEventLoopGapBetween(
  startMs: number,
  endMs: number,
  now = performance.now()
): number {
  let maxGap = 0
  for (let i = 0; i < gapRingCount; i++) {
    const b = i * 3
    if (gapRing[b]! <= endMs && gapRing[b + 1]! >= startMs && gapRing[b + 2]! > maxGap) {
      maxGap = gapRing[b + 2]!
    }
  }
  const pending = probeExpectedAtMs > 0 ? now - probeExpectedAtMs : 0
  if (isCountedGap(pending) && probeExpectedAtMs <= endMs && now >= startMs) {
    maxGap = Math.max(maxGap, pending)
  }
  return Math.round(maxGap)
}

/** Flush any reportable open stall window before orderly shutdown closes the trace sink. */
export const flushEventLoopStallProbe = (): void => activeStallFlusher?.()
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

export type EventLoopPowerContext = {
  systemIdleState?: string
  onBatteryPower?: boolean
}

function isEventLoopDelayProbeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ORCA_E2E_USER_DATA_DIR) || env[EVENT_LOOP_DELAY_PROBE_ENV] === '1'
}

function mainThreadCpuMs(): number {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1_000
}

export function traceStallWindow(
  processKind: EventLoopDelayWindow['process'],
  readPowerContext?: () => EventLoopPowerContext | null,
  readExtra?: () => object | undefined
): (window: EventLoopStallWindow) => void {
  return (window: EventLoopStallWindow): void => {
    const powerContext = readPowerContext?.() ?? null
    startSpan('eventLoop.stalls', {
      attributes: {
        'eventLoop.process': processKind,
        'eventLoop.windowMs': window.windowMs,
        'eventLoop.maxGapMs': window.maxGapMs,
        'eventLoop.maxGapCpuMs': window.maxGapCpuMs,
        'eventLoop.stallsSeen': window.stallsSeen,
        'eventLoop.stalledMsSeen': window.stalledMsSeen,
        'eventLoop.cpuMs': window.cpuMs,
        'eventLoop.uncountedMaxGapMs': window.uncountedMaxGapMs,
        'eventLoop.idleTickMaxCpuMs': window.idleTickMaxCpuMs,
        ...(window.maxGapWallDriftMs === undefined
          ? {}
          : { 'eventLoop.maxGapWallDriftMs': window.maxGapWallDriftMs }),
        ...(window.maxGapSleepOverlap === undefined
          ? {}
          : { 'eventLoop.maxGapSleepOverlap': window.maxGapSleepOverlap }),
        ...(window.suspendsSinceLastTick === undefined
          ? {}
          : { 'eventLoop.suspendsSinceLastTick': window.suspendsSinceLastTick }),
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
              'eventLoop.longGapSyncCallMs': Math.round(window.longGapSyncCall.durationMs),
              ...(window.longGapSyncCall.cpuMs === undefined
                ? {}
                : { 'eventLoop.longGapSyncCallCpuMs': Math.round(window.longGapSyncCall.cpuMs) })
            }
          : {}),
        ...readExtra?.(),
        ...(powerContext?.systemIdleState === undefined
          ? {}
          : { 'host.systemIdleState': powerContext.systemIdleState }),
        ...(powerContext?.onBatteryPower === undefined
          ? {}
          : { 'host.onBatteryPower': powerContext.onBatteryPower }),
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
 * Main and orcad trace event-loop stall summaries so local logs show freezes;
 * the per-second histogram file stays opt-in for perf runs and keeps a fixed tick.
 */
export function startEventLoopDelayProbe(
  processKind: EventLoopDelayWindow['process'],
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env,
  readPowerContext?: () => EventLoopPowerContext | null
): void {
  const startedAt = performance.now()
  const startedWallAt = Date.now()
  const delayReport = isEventLoopDelayProbeEnabled(env)
    ? createDelayReport(processKind, userDataPath, startedAt)
    : null
  const fallbacks = processKind === 'main' ? createLayoutFallbackWindowTracker() : null
  const stallSummary = createEventLoopStallSummary(
    startedAt,
    {
      ...MAIN_STALL_SUMMARY,
      ...(delayReport ? {} : { idle: MAIN_IDLE_TICKS }),
      syncCalls: { longest: longestSyncCall, reset: resetSyncCalls },
      onWindowReset: fallbacks?.reset,
      power: { suspendCount: systemSuspendCount, timestamps: getSystemPowerTimestamps }
    },
    traceStallWindow(processKind, readPowerContext, fallbacks?.readSpanAttributes),
    startedWallAt
  )
  recordSyncCallsOnThisThread(true)
  let timer: ReturnType<typeof setTimeout> | null = null
  let paused = false
  const unsubPower = subscribeSystemPowerLifecycle({
    onSuspend: () => {
      paused = true
      probeExpectedAtMs = 0
      stallSummary.pause()
    },
    onResume: () => {
      paused = false
      const now = performance.now()
      probeExpectedAtMs = now + TICK_MS
      stallSummary.resume(now, mainThreadCpuMs(), Date.now())
    }
  })
  const schedule = (delayMs: number, baseNow: number): void => {
    probeExpectedAtMs = paused ? 0 : baseNow + delayMs
    timer = setTimeout(() => {
      const now = performance.now()
      if (!paused && probeExpectedAtMs > 0) {
        recordGap(probeExpectedAtMs, now, now - probeExpectedAtMs)
      }
      const nextDelayMs = stallSummary.tick(now, mainThreadCpuMs(), Date.now())
      delayReport?.(now)
      schedule(nextDelayMs, now)
    }, delayMs)
    timer.unref?.()
  }
  setSlowRpcEventLoopGapReader(maxEventLoopGapBetween)
  activeStallFlusher = () => {
    clearTimeout(timer ?? undefined)
    unsubPower()
    probeExpectedAtMs = 0
    activeStallFlusher = null
    setBeforeObservabilityShutdown(null)
    stallSummary.flush(performance.now(), mainThreadCpuMs(), Date.now())
  }
  setBeforeObservabilityShutdown(activeStallFlusher)
  schedule(TICK_MS, startedAt)
}
