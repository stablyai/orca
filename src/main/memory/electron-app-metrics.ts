import type { AppEnvironment, AppProcessMetric } from '../../shared/app-lifecycle/app-environment'
import type { AppMemory, UsageValues } from '../../shared/diagnostics/process-stats-types'
import { getLocalDaemonPid } from './local-daemon-pid'
import type { ProcIndex } from './process-index'
import { clampMemoryMetric, optionalCommitField } from './memory-snapshot-values'

export type ElectronAppBuckets = {
  app: Omit<AppMemory, 'history'>
  browser: UsageValues
  hasBrowserProcesses: boolean
  /** Every Orca process (browser pages aside) and the daemon had a host reading in its metric. */
  appComplete: boolean
}

function electronMetricMemoryBytes(proc: AppProcessMetric, processIndex: ProcIndex): number {
  const hostMemory = processIndex.byPid.get(proc.pid)?.memory
  if (typeof hostMemory === 'number' && Number.isFinite(hostMemory) && hostMemory > 0) {
    return hostMemory
  }
  // Prefer host RSS over shared macOS Electron mappings; retain Electron fallback for vanished processes.
  return clampMemoryMetric(proc.memory?.workingSetSize) * 1024
}

export function bucketElectronMetrics(
  metrics: readonly AppProcessMetric[],
  processIndex: ProcIndex,
  browserRendererPids: ReadonlySet<number>,
  daemonPid: number | null = getLocalDaemonPid()
): ElectronAppBuckets {
  const main = { cpu: 0, memory: 0, privateMemory: 0 }
  const renderer = { cpu: 0, memory: 0, privateMemory: 0 }
  const other = { cpu: 0, memory: 0, privateMemory: 0 }
  const browser = { cpu: 0, memory: 0, privateMemory: 0 }
  let hasBrowserProcesses = false
  let appComplete = true

  const electronPids = new Set<number>()
  for (const proc of metrics) {
    electronPids.add(proc.pid)
    const cpu = clampMemoryMetric(proc.cpu?.percentCPUUsage)
    const memoryBytes = electronMetricMemoryBytes(proc, processIndex)
    // Electron does not report helper-process commit; reuse the host sweep.
    const privateBytes = clampMemoryMetric(processIndex.byPid.get(proc.pid)?.privateMemory)

    const type = (typeof proc.type === 'string' ? proc.type : '').toLowerCase()
    let target = other
    if (type === 'browser') {
      target = main
    } else if (type === 'renderer' || type === 'tab') {
      if (browserRendererPids.has(proc.pid)) {
        target = browser
        hasBrowserProcesses = true
      } else {
        target = renderer
      }
    }

    if (target !== browser) {
      const hostRow = processIndex.byPid.get(proc.pid)
      // Electron's own value is resident size on macOS: an estimate, not the panel's metric.
      appComplete &&= hostRow !== undefined && hostRow.memory > 0 && !hostRow.memoryApproximate
    }
    target.cpu += cpu
    target.memory += memoryBytes
    target.privateMemory += privateBytes
  }

  // The terminal daemon is detached from Electron, so getAppMetrics omits it; its PTY children stay with their worktrees.
  const daemon = daemonPid === null ? undefined : processIndex.byPid.get(daemonPid)
  if (daemonPid !== null && !electronPids.has(daemonPid)) {
    // A known daemon with no row (restarting, or gone mid-sweep) leaves Orca's total short.
    appComplete &&= daemon !== undefined && daemon.memory > 0 && !daemon.memoryApproximate
  }
  if (daemon && !electronPids.has(daemon.pid)) {
    other.cpu += daemon.cpu
    other.memory += daemon.memory
    other.privateMemory += clampMemoryMetric(daemon.privateMemory)
  }

  const usage = (bucket: typeof main): UsageValues => ({
    cpu: bucket.cpu,
    memory: bucket.memory,
    ...optionalCommitField(processIndex.hasPrivateMemory, bucket.privateMemory)
  })

  return {
    app: {
      main: usage(main),
      renderer: usage(renderer),
      other: usage(other),
      ...usage({
        cpu: main.cpu + renderer.cpu + other.cpu,
        memory: main.memory + renderer.memory + other.memory,
        privateMemory: main.privateMemory + renderer.privateMemory + other.privateMemory
      })
    },
    browser: usage(browser),
    hasBrowserProcesses,
    appComplete: appComplete && metrics.length > 0
  }
}

const EMPTY_PIDS: ReadonlySet<number> = new Set()

export function readElectronAppMetrics(
  env: Pick<AppEnvironment, 'getAppMetrics' | 'getBrowserRendererPids'>,
  processIndex: ProcIndex,
  daemonPid: number | null = getLocalDaemonPid()
): ElectronAppBuckets {
  const metrics = env.getAppMetrics()
  // Skip WebContents enumeration on Node hosts (orcad) where getAppMetrics() is empty.
  const browserPids =
    metrics.length > 0 ? (env.getBrowserRendererPids?.() ?? EMPTY_PIDS) : EMPTY_PIDS
  return bucketElectronMetrics(metrics, processIndex, browserPids, daemonPid)
}
