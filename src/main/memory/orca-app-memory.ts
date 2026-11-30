import { readFile } from 'node:fs/promises'
import {
  getAppEnvironment,
  type AppEnvironment,
  type AppProcessMetric
} from '../../shared/app-lifecycle/app-environment'
import {
  ORCA_APP_MEMORY_MAX_AGE_MS,
  type OrcaAppMemoryReading
} from '../../shared/diagnostics/orca-app-memory-reading'
import { readDarwinHelperFootprints } from './darwin-process-footprint'
import { bucketElectronMetrics } from './electron-app-metrics'
import { getKnownLocalDaemonPid, getLocalDaemonPid } from './local-daemon-pid'
import { getProcessMemoryMetric } from './process-memory-metric'
import type { ProcIndex, ProcRow } from './process-index'
import { readSystemMemoryLevel, type SystemMemoryLevel } from './system-memory-pressure'

/** Process-wide: one status bar read per 2 minutes at most, across every window (30 per hour). */
export const ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS = 120_000
/** Failed or partial reads double the wait, up to this. */
export const ORCA_APP_MEMORY_MAX_BACKOFF_MS = 16 * 60_000
const LINUX_STATUS_TIMEOUT_MS = 1_000

type ElectronMetricsEnv = Pick<AppEnvironment, 'getAppMetrics' | 'getBrowserRendererPids'>
const EMPTY_PIDS: ReadonlySet<number> = new Set()

/**
 * Orca's memory as the Resources panel's "Orca" owner shows it: Orca's Electron processes except
 * embedded browser pages, plus the terminal daemon, each from the index's host value when present.
 * The panel's sweep (readElectronAppMetrics) and the status bar both sum through bucketElectronMetrics.
 */
export function orcaAppMemoryOf(
  metrics: readonly AppProcessMetric[],
  processIndex: ProcIndex,
  browserPids: ReadonlySet<number>,
  daemonPid: number | null
): number {
  return bucketElectronMetrics(metrics, processIndex, browserPids, daemonPid).app.memory
}

export function readOrcaAppMemory(
  env: ElectronMetricsEnv,
  processIndex: ProcIndex,
  daemonPid: number | null = getLocalDaemonPid()
): number {
  const metrics = env.getAppMetrics()
  return orcaAppMemoryOf(metrics, processIndex, browserPidsOf(env, metrics), daemonPid)
}

function browserPidsOf(
  env: ElectronMetricsEnv,
  metrics: readonly AppProcessMetric[]
): ReadonlySet<number> {
  return metrics.length > 0 ? (env.getBrowserRendererPids?.() ?? EMPTY_PIDS) : EMPTY_PIDS
}

export type OrcaAppMemoryDeps = {
  env: () => ElectronMetricsEnv
  platform: NodeJS.Platform
  now: () => number
  memoryLevel: () => SystemMemoryLevel
  /** The daemon the current generation authenticated as: memory only, no pid-file read. */
  daemonPid: () => number | null
  readHelperFootprints: () => Promise<ReadonlyMap<number, number> | null>
  readLinuxRss: (pid: number) => Promise<number | null>
}

const defaultDeps: OrcaAppMemoryDeps = {
  env: getAppEnvironment,
  platform: process.platform,
  now: Date.now,
  memoryLevel: () => readSystemMemoryLevel(),
  daemonPid: getKnownLocalDaemonPid,
  readHelperFootprints: () => readDarwinHelperFootprints(),
  readLinuxRss
}

type Sample = { bytes: number; collectedAt: number }
type ReadResult = { ok: true; sample: Sample } | { ok: false; reason: ReadFailure }
export type ReadFailure = 'helper-unavailable' | 'partial' | 'not-admitted' | 'empty'

let latest: Sample | null = null
// Windows can't read another process in-process, so the daemon's bytes carry over from a sweep.
let sweptDaemon: { pid: number; memory: number; at: number } | null = null
let nextReadAt = Number.NEGATIVE_INFINITY
let failures = 0
let lastFailure: ReadFailure | null = null
// One collection at a time across the status bar, the panel and paired diagnostics.
let badgeRead: Promise<void> | null = null
let sweep: Promise<void> | null = null

function currentReading(now: number): OrcaAppMemoryReading {
  return latest && now - latest.collectedAt <= ORCA_APP_MEMORY_MAX_AGE_MS
    ? { state: 'measured', bytes: latest.bytes, collectedAt: latest.collectedAt }
    : { state: 'unavailable' }
}

function accept(sample: Sample): void {
  if (!latest || sample.collectedAt >= latest.collectedAt) {
    latest = sample
  }
}

/** Each panel or diagnostics sweep refreshes the status bar's sample, so both show one reading. */
export function recordSweptOrcaAppMemory(
  bytes: number,
  processIndex: ProcIndex,
  collectedAt: number,
  daemonPid: number | null
): void {
  if (Number.isFinite(bytes) && bytes > 0) {
    accept({ bytes, collectedAt })
  }
  const daemon = daemonPid === null ? undefined : processIndex.byPid.get(daemonPid)
  sweptDaemon = daemon ? { pid: daemon.pid, memory: daemon.memory, at: collectedAt } : null
}

/** Runs a full sweep only once no status bar read is in flight; status bar requests then join it. */
export function runExclusiveMemorySweep<T>(run: () => Promise<T>): Promise<T> {
  const started = (badgeRead ?? Promise.resolve()).then(run)
  // Never rejects: joiners only need to know the sweep settled; its caller handles the failure.
  const tracked: Promise<void> = started.then(
    () => {},
    () => {}
  )
  void tracked.finally(() => {
    if (sweep === tracked) {
      sweep = null
    }
  })
  sweep = tracked
  return started
}

/**
 * The status bar's reading. A fresh read needs an admitted sender (focused, visible, not minimized),
 * no sample newer than the interval, the backoff passed, and no OS memory pressure. Requests during
 * a read or sweep join it; nothing here cancels a helper run.
 */
export async function getOrcaAppMemory(
  admitted: () => boolean,
  deps: OrcaAppMemoryDeps = defaultDeps
): Promise<OrcaAppMemoryReading> {
  const joined = badgeRead ?? sweep
  if (joined) {
    await joined.catch(() => {})
    return currentReading(deps.now())
  }
  const now = deps.now()
  const sampledRecently =
    latest !== null && now - latest.collectedAt < ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS
  if (!admitted() || sampledRecently || now < nextReadAt || deps.memoryLevel() !== 'none') {
    return currentReading(now)
  }
  nextReadAt = Number.POSITIVE_INFINITY
  const read = readFresh(deps, admitted)
    .catch((): ReadResult => ({ ok: false, reason: 'empty' }))
    .then((result) => {
      if (result.ok) {
        accept(result.sample)
        failures = 0
        lastFailure = null
      } else {
        failures += 1
        lastFailure = result.reason
      }
      const backoff = Math.min(
        ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS * 2 ** Math.min(failures, 4),
        ORCA_APP_MEMORY_MAX_BACKOFF_MS
      )
      nextReadAt = now + backoff
    })
    .finally(() => {
      badgeRead = null
    })
  badgeRead = read
  await read
  return currentReading(deps.now())
}

async function readFresh(deps: OrcaAppMemoryDeps, admitted: () => boolean): Promise<ReadResult> {
  const daemonPid = deps.daemonPid()
  const hostMemory = new Map<number, number>()
  if (deps.platform === 'darwin') {
    // Electron reports resident size on macOS; the panel shows footprint, so never mix the two.
    const footprints = await deps.readHelperFootprints()
    if (!footprints) {
      return { ok: false, reason: 'helper-unavailable' }
    }
    for (const [pid, bytes] of footprints) {
      hostMemory.set(pid, bytes)
    }
  } else if (daemonPid !== null) {
    // Linux VmRSS and Windows working set are the counters the sweep reads, so Electron's values stand.
    const daemonBytes =
      deps.platform === 'linux'
        ? await withTimeout(deps.readLinuxRss(daemonPid), LINUX_STATUS_TIMEOUT_MS)
        : sweptDaemonBytes(daemonPid, deps.now())
    if (daemonBytes === null) {
      return { ok: false, reason: 'partial' }
    }
    hostMemory.set(daemonPid, daemonBytes)
  }
  // Recheck: the window may have lost focus while the helper ran.
  if (!admitted()) {
    return { ok: false, reason: 'not-admitted' }
  }
  const env = deps.env()
  const metrics = env.getAppMetrics()
  const browserPids = browserPidsOf(env, metrics)
  const rows = new Map<number, ProcRow>()
  const wanted = [
    ...metrics.filter((metric) => !browserPids.has(metric.pid)).map((metric) => metric.pid),
    ...(daemonPid === null ? [] : [daemonPid])
  ]
  for (const pid of wanted) {
    const bytes = hostMemory.get(pid)
    if (bytes !== undefined) {
      rows.set(pid, { pid, ppid: 0, cpu: 0, memory: bytes })
    } else if (deps.platform === 'darwin') {
      // A process the helper missed would fall back to resident size: report partial instead.
      return { ok: false, reason: 'partial' }
    }
  }
  const index: ProcIndex = {
    byPid: rows,
    childrenOf: new Map(),
    hasPrivateMemory: false,
    memoryMetric: deps.platform === 'darwin' ? 'footprint' : getProcessMemoryMetric(deps.platform)
  }
  const bytes = orcaAppMemoryOf(metrics, index, browserPids, daemonPid)
  return bytes > 0
    ? { ok: true, sample: { bytes, collectedAt: deps.now() } }
    : { ok: false, reason: 'empty' }
}

function sweptDaemonBytes(pid: number, now: number): number | null {
  // A restarted daemon has a new pid; an old reading is not this daemon's.
  return sweptDaemon?.pid === pid && now - sweptDaemon.at <= ORCA_APP_MEMORY_MAX_AGE_MS
    ? sweptDaemon.memory
    : null
}

function withTimeout<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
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

/** VmRSS from /proc, the value `ps rss` reports; in-process and asynchronous. */
async function readLinuxRss(pid: number): Promise<number | null> {
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8')
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)
    return match ? Number.parseInt(match[1], 10) * 1024 : null
  } catch {
    return null
  }
}

export function lastOrcaAppMemoryFailureForTest(): ReadFailure | null {
  return lastFailure
}

export function resetOrcaAppMemoryForTest(): void {
  latest = null
  sweptDaemon = null
  nextReadAt = Number.NEGATIVE_INFINITY
  failures = 0
  lastFailure = null
  badgeRead = null
  sweep = null
}
