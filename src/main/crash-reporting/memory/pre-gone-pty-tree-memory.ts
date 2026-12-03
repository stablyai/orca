import { performance } from 'node:perf_hooks'
import { enumerateHostProcesses, readExecutableNames } from '../../memory/host-process-index'
import { getKnownLocalDaemonPid } from '../../memory/local-daemon-pid'
import {
  hasRegisteredPtyWithPid,
  listRegisteredPtys,
  type PtyRegistration
} from '../../memory/pty-registry'
import { getSystemMemoryDetails, SYSTEM_MEMORY_KEY_PREFIX } from './system-memory-details'
import {
  PTY_TREE_MEMORY_KEY_PREFIX,
  collectPtyProcesses,
  ptyTopProcessDetails,
  renamePtyTreeMemoryDetails,
  summarizePtyTreeMemory,
  type CrashReportDetails,
  type PtyTopProcess
} from './pty-tree-memory-summary'

export { renamePtyTreeMemoryDetails }

// Why: app.getAppMetrics() cannot see PTY children (agents, shells), which can own the
// commit an OOM exhausts. A host sweep spawns ps/PowerShell, so a pressure episode decides
// when one is useful (its start, then new lows) and a global token bucket caps how often.

export const PTY_TREE_MEMORY_MIN_SAMPLE_INTERVAL_MS = 30_000
// At most 4 + 12 sweeps in any hour, 12/h sustained, failures included.
const SWEEP_TOKEN_CAPACITY = 4
const SWEEP_TOKEN_REFILL_MS = 5 * 60_000
// A sweep that keeps failing then probes rarely instead of spending the budget.
const FAILURES_BEFORE_PROBING = 3
const FAILED_PROBE_INTERVAL_MS = 30 * 60_000
const HEADROOM_DROP_MAX_MB = 512
const HEADROOM_DROP_FRACTION = 0.25
// An episode ends only this far above the threshold, so hovering at it is one episode.
const EPISODE_END_MARGIN_MB = 512
const PRESSURE_HEADROOM_MAX_MB = 4096
const PRESSURE_HEADROOM_FRACTION = 0.2
// Below this, spawning PowerShell could itself tip the host over; keep the earlier sample.
const MIN_HEADROOM_TO_SAMPLE_MB = 256
const SWEEP_OVERALL_TIMEOUT_MS = 10_000

type PtyTreeMemorySample = {
  details: CrashReportDetails
  sampledAtMs: number
  top: PtyTopProcess[]
  candidates: PtyTopProcess[]
  windows: boolean
}

let sample: PtyTreeMemorySample | null = null
type PressureEpisode = {
  /** Headroom at the last stored sweep; null until one succeeds. */
  sweptLowMB: number | null
}

// Admission state outlives episodes, so re-entering pressure cannot reset it.
// Tokens are held as milliseconds of refill time so admission is exact integer math.
const FULL_BUCKET_MS = SWEEP_TOKEN_CAPACITY * SWEEP_TOKEN_REFILL_MS
const admission: {
  bucketMs: number
  refilledAtMs: number | null
  lastAttemptAtMs: number | null
  consecutiveFailures: number
} = {
  bucketMs: FULL_BUCKET_MS,
  refilledAtMs: null,
  lastAttemptAtMs: null,
  consecutiveFailures: 0
}

let episode: PressureEpisode | null = null
let generation = 0
let activeSweep: Promise<PtyTreeMemorySample | null> | null = null

function hasPtyProcessesToSample(): boolean {
  return (
    hasRegisteredPtyWithPid() ||
    (sample?.candidates.some(
      ({ owner, row }) => owner?.pty.lifetime?.exit !== undefined && row.pid !== owner.pty.pid
    ) ??
      false)
  )
}

function hostDetail(details: CrashReportDetails, suffix: string): number | undefined {
  const value = details[`${SYSTEM_MEMORY_KEY_PREFIX}${suffix}`]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Memory the host can still hand out: Windows commit, Linux MemAvailable, macOS free + reclaimable. */
export function hostMemoryHeadroom(
  details: CrashReportDetails,
  platform: NodeJS.Platform
): { headroomMB: number; limitMB: number } | null {
  if (platform === 'win32') {
    const headroomMB = hostDetail(details, 'SwapFreeMB')
    const limitMB = hostDetail(details, 'SwapTotalMB')
    return headroomMB === undefined || limitMB === undefined ? null : { headroomMB, limitMB }
  }
  const limitMB = hostDetail(details, 'TotalMB')
  if (limitMB === undefined) {
    return null
  }
  if (platform === 'linux') {
    const headroomMB = hostDetail(details, 'AvailableMB')
    return headroomMB === undefined ? null : { headroomMB, limitMB }
  }
  const freeMB = hostDetail(details, 'FreeMB')
  if (freeMB === undefined) {
    return null
  }
  const reclaimableMB =
    (hostDetail(details, 'FileBackedMB') ?? 0) + (hostDetail(details, 'PurgeableMB') ?? 0)
  return { headroomMB: freeMB + reclaimableMB, limitMB }
}

function pressureThresholdMB(limitMB: number): number {
  return Math.min(PRESSURE_HEADROOM_MAX_MB, limitMB * PRESSURE_HEADROOM_FRACTION)
}

/** Open, keep or close the pressure episode; returns the headroom when in one. */
function trackEpisode(details: CrashReportDetails, platform: NodeJS.Platform): number | null {
  const headroom = hostMemoryHeadroom(details, platform)
  if (!headroom) {
    return null
  }
  const thresholdMB = pressureThresholdMB(headroom.limitMB)
  if (headroom.headroomMB >= thresholdMB + EPISODE_END_MARGIN_MB) {
    episode = null
    return null
  }
  if (!episode && headroom.headroomMB >= thresholdMB) {
    return null
  }
  episode ??= { sweptLowMB: null }
  return headroom.headroomMB
}

function sweepUseful(current: PressureEpisode, headroomMB: number): boolean {
  if (headroomMB < MIN_HEADROOM_TO_SAMPLE_MB) {
    return false
  }
  if (current.sweptLowMB === null) {
    return true
  }
  const step = Math.min(HEADROOM_DROP_MAX_MB, current.sweptLowMB * HEADROOM_DROP_FRACTION)
  return headroomMB <= current.sweptLowMB - step
}

function admitSweep(nowMs: number): boolean {
  if (admission.refilledAtMs !== null) {
    const elapsedMs = Math.max(0, nowMs - admission.refilledAtMs)
    admission.bucketMs = Math.min(FULL_BUCKET_MS, admission.bucketMs + elapsedMs)
  }
  admission.refilledAtMs = nowMs
  const sinceAttemptMs =
    admission.lastAttemptAtMs === null ? Infinity : nowMs - admission.lastAttemptAtMs
  const spacingMs =
    admission.consecutiveFailures >= FAILURES_BEFORE_PROBING
      ? FAILED_PROBE_INTERVAL_MS
      : PTY_TREE_MEMORY_MIN_SAMPLE_INTERVAL_MS
  if (sinceAttemptMs < spacingMs || admission.bucketMs < SWEEP_TOKEN_REFILL_MS) {
    return false
  }
  admission.bucketMs -= SWEEP_TOKEN_REFILL_MS
  admission.lastAttemptAtMs = nowMs
  return true
}

function withSweepTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

function startSharedSweep(
  ptys: readonly PtyRegistration[],
  daemonPid: number | null,
  nowMs: number,
  platform: NodeJS.Platform,
  onSuccess?: () => void
): Promise<PtyTreeMemorySample | null> {
  const startedGeneration = generation
  // Skip CPU: it would reset the resource view's CPU baseline.
  const pending = withSweepTimeout(
    collectPtyTreeMemory(ptys, daemonPid, nowMs, platform),
    SWEEP_OVERALL_TIMEOUT_MS
  )
    .then((next) => {
      if (startedGeneration !== generation) {
        return null
      }
      if (next === undefined) {
        return null
      }
      if (!next) {
        admission.consecutiveFailures += 1
        return null
      }
      sample = next
      admission.consecutiveFailures = 0
      onSuccess?.()
      return next
    })
    .finally(() => {
      if (activeSweep === pending) {
        activeSweep = null
      }
    })
  activeSweep = pending
  return pending
}

/** Called with each host sample; sweeps at an episode's start and new lows, within budget. */
export function notePreGoneHostMemorySample(
  hostDetails: CrashReportDetails,
  nowMs: number,
  platform: NodeJS.Platform = process.platform,
  // Admission spacing uses a monotonic clock so wall-clock changes cannot skip or stall it.
  monotonicMs: number = performance.now()
): void {
  const headroomMB = trackEpisode(hostDetails, platform)
  const current = episode
  if (
    activeSweep ||
    headroomMB === null ||
    !current ||
    !sweepUseful(current, headroomMB) ||
    !hasPtyProcessesToSample() ||
    !admitSweep(monotonicMs)
  ) {
    return
  }
  // Capture what to attribute now: a PTY closing mid-sweep must not erase its evidence.
  const ptys = listRegisteredPtys().filter((pty) => pty.pid != null)
  const daemonPid = getKnownLocalDaemonPid()
  void startSharedSweep(ptys, daemonPid, nowMs, platform, () => {
    current.sweptLowMB = headroomMB
  })
}

async function collectPtyTreeMemory(
  ptys: readonly PtyRegistration[],
  daemonPid: number | null,
  sampledAtMs: number,
  platform: NodeJS.Platform
): Promise<PtyTreeMemorySample | null | undefined> {
  const windows = platform === 'win32'
  const previous = windows ? (sample?.candidates ?? []) : []
  const activePtys = windows ? ptys.filter((pty) => !pty.lifetime?.exit) : ptys
  const activeCandidates = previous.filter(({ owner }) => !owner?.pty.lifetime?.exit)
  const index = await enumerateHostProcesses({
    trackCpu: false,
    withNames: true,
    withStartTimes: true
  })
  if (index.byPid.size === 0) {
    return null
  }
  const { rows, top, candidates } = collectPtyProcesses(
    index,
    activePtys,
    previous,
    sampledAtMs,
    windows
  )
  await readExecutableNames(top.map(({ row }) => row))
  if (
    windows &&
    sample &&
    (activePtys.some((pty) => pty.lifetime?.exit) ||
      activeCandidates.some(({ owner }) => owner?.pty.lifetime?.exit))
  ) {
    // A snapshot already in flight cannot prove survival past a newly observed exit.
    return undefined
  }
  return {
    sampledAtMs,
    top,
    candidates,
    windows,
    details: summarizePtyTreeMemory(index, ptys, daemonPid, rows, windows)
  }
}

function formatIncidentSample(
  entry: PtyTreeMemorySample | null,
  nowMs: number
): CrashReportDetails | null {
  if (!entry) {
    return null
  }
  return {
    [`${PTY_TREE_MEMORY_KEY_PREFIX}SampleAgeMs`]: Math.max(0, nowMs - entry.sampledAtMs),
    ...entry.details,
    ...ptyTopProcessDetails(entry.top, entry.windows)
  }
}

/** Share one bounded, headroom-gated sweep across pressure sampling and incident callers. */
export function capturePtyTreeMemoryAtIncident({
  allowCachedFallback = false,
  nowMs = Date.now(),
  monotonicMs = performance.now(),
  platform = process.platform,
  hostDetails
}: {
  allowCachedFallback?: boolean
  nowMs?: number
  monotonicMs?: number
  platform?: NodeJS.Platform
  hostDetails?: CrashReportDetails
} = {}): Promise<CrashReportDetails | null> {
  if (activeSweep) {
    return activeSweep.then((captured) =>
      formatIncidentSample(captured ?? (allowCachedFallback ? sample : null), nowMs)
    )
  }
  if (!hasPtyProcessesToSample()) {
    return Promise.resolve(null)
  }
  const currentHost = hostDetails ?? getSystemMemoryDetails(platform)
  const headroom = hostMemoryHeadroom(currentHost, platform)
  if (
    headroom === null ||
    headroom.headroomMB < MIN_HEADROOM_TO_SAMPLE_MB ||
    !admitSweep(monotonicMs)
  ) {
    return Promise.resolve(allowCachedFallback ? formatIncidentSample(sample, nowMs) : null)
  }
  const ptys = listRegisteredPtys().filter((pty) => pty.pid != null)
  return startSharedSweep(ptys, getKnownLocalDaemonPid(), nowMs, platform).then((captured) =>
    formatIncidentSample(captured ?? (allowCachedFallback ? sample : null), nowMs)
  )
}

export function preGonePtyTreeMemoryDetails(nowMs: number): CrashReportDetails {
  return formatIncidentSample(sample, nowMs) ?? {}
}
