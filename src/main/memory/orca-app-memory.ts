import { readFile } from 'node:fs/promises'
import { getAppEnvironment, type AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { readDarwinHelperFootprints } from './darwin-process-footprint'
import { readElectronAppMetrics } from './electron-app-metrics'
import { getLocalDaemonPid } from './local-daemon-pid'
import { getProcessMemoryMetric } from './process-memory-metric'
import type { ProcIndex, ProcRow } from './process-index'
import { readSystemMemoryLevel, type SystemMemoryLevel } from './system-memory-pressure'

/** A status bar read newer than this reuses the cached value, so it starts at most 30 helper runs per focused hour. */
export const ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS = 120_000

type ElectronMetricsEnv = Pick<AppEnvironment, 'getAppMetrics' | 'getBrowserRendererPids'>

/**
 * Orca's memory as the Resources panel's "Orca" owner shows it: Orca's Electron processes except
 * embedded browser pages, plus the terminal daemon. Each process uses the host sweep's value when
 * the index has it, else Electron's. The panel sweep and the status bar both use this definition.
 */
export function readOrcaAppMemory(
  env: ElectronMetricsEnv,
  processIndex: ProcIndex,
  daemonPid: number | null = getLocalDaemonPid()
): number {
  return readElectronAppMetrics(env, processIndex, daemonPid).app.memory
}

export type OrcaAppMemoryDeps = {
  env: () => ElectronMetricsEnv
  platform: NodeJS.Platform
  now: () => number
  memoryLevel: () => SystemMemoryLevel
  daemonPid: () => number | null
  readHelperFootprints: () => Promise<ReadonlyMap<number, number> | null>
  readLinuxRss: (pid: number) => Promise<number | null>
}

const defaultDeps: OrcaAppMemoryDeps = {
  env: getAppEnvironment,
  platform: process.platform,
  now: Date.now,
  memoryLevel: () => readSystemMemoryLevel(),
  daemonPid: getLocalDaemonPid,
  readHelperFootprints: readDarwinHelperFootprints,
  readLinuxRss
}

let latest: { bytes: number; at: number } | null = null
// Windows has no in-process read of another process, so the daemon carries over from the last sweep.
let sweptDaemon: { pid: number; memory: number } | null = null
let lastReadAt = Number.NEGATIVE_INFINITY
let inflight: Promise<number | null> | null = null

/** Each panel sweep refreshes the status bar's value, so both show one reading. */
export function recordSweptOrcaAppMemory(
  bytes: number,
  processIndex: ProcIndex,
  now: number,
  daemonPid: number | null = getLocalDaemonPid()
): void {
  if (Number.isFinite(bytes) && bytes > 0) {
    latest = { bytes, at: now }
  }
  const daemon = daemonPid === null ? undefined : processIndex.byPid.get(daemonPid)
  sweptDaemon = daemon ? { pid: daemon.pid, memory: daemon.memory } : null
}

/**
 * The status bar's value. A fresh read happens only for a focused window, at most once per
 * interval, never beside another one, and not under OS memory pressure; otherwise the last value.
 */
export function getOrcaAppMemory(
  focused: boolean,
  deps: OrcaAppMemoryDeps = defaultDeps
): Promise<number | null> {
  if (inflight) {
    return inflight
  }
  const now = deps.now()
  const newest = Math.max(lastReadAt, latest?.at ?? Number.NEGATIVE_INFINITY)
  if (
    !focused ||
    now - newest < ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS ||
    deps.memoryLevel() !== 'none'
  ) {
    return Promise.resolve(latest?.bytes ?? null)
  }
  lastReadAt = now
  const read = readFresh(deps)
    .catch(() => null)
    .then((bytes) => {
      if (bytes !== null && bytes > 0) {
        latest = { bytes, at: deps.now() }
      }
      return latest?.bytes ?? null
    })
    .finally(() => {
      inflight = null
    })
  inflight = read
  return read
}

async function readFresh(deps: OrcaAppMemoryDeps): Promise<number | null> {
  const daemonPid = deps.daemonPid()
  const rows = new Map<number, ProcRow>()
  const addRow = (pid: number, memory: number): void => {
    rows.set(pid, { pid, ppid: 0, cpu: 0, memory })
  }
  if (deps.platform === 'darwin') {
    // Electron reports resident size here, which counts shared pages per process; the panel shows footprint.
    const footprints = await deps.readHelperFootprints()
    if (!footprints) {
      return null
    }
    for (const [pid, bytes] of footprints) {
      addRow(pid, bytes)
    }
  } else if (daemonPid !== null) {
    // Linux VmRSS and Windows working set are the counters the panel's sweep reads, so Electron's values stand.
    const daemonMemory =
      deps.platform === 'linux'
        ? await deps.readLinuxRss(daemonPid)
        : sweptDaemon?.pid === daemonPid
          ? sweptDaemon.memory
          : null
    if (daemonMemory !== null) {
      addRow(daemonPid, daemonMemory)
    }
  }
  const index: ProcIndex = {
    byPid: rows,
    childrenOf: new Map(),
    hasPrivateMemory: false,
    memoryMetric: deps.platform === 'darwin' ? 'footprint' : getProcessMemoryMetric(deps.platform)
  }
  const bytes = readOrcaAppMemory(deps.env(), index, daemonPid)
  return bytes > 0 ? bytes : null
}

/** VmRSS from /proc, the value `ps rss` reports; in-process, no child process. */
async function readLinuxRss(pid: number): Promise<number | null> {
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8')
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)
    return match ? Number.parseInt(match[1], 10) * 1024 : null
  } catch {
    return null
  }
}

export function resetOrcaAppMemoryForTest(): void {
  latest = null
  sweptDaemon = null
  lastReadAt = Number.NEGATIVE_INFINITY
  inflight = null
}
