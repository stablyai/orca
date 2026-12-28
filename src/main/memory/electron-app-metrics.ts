import type {
  AppEnvironment,
  AppProcessMetric,
  DesktopMetrics
} from '../../shared/app-lifecycle/app-environment'
import type { AppMemory, UsageValues } from '../../shared/diagnostics/process-stats-types'
import { getLocalDaemonPid } from './local-daemon-pid'
import type { ProcIndex } from './process-index'
import { clampMemoryMetric, optionalCommitField } from './memory-snapshot-values'

export type ElectronAppBuckets = {
  app: Omit<AppMemory, 'history'>
  browser: UsageValues
  hasBrowserProcesses: boolean
}

export function bucketElectronMetrics(
  metrics: readonly AppProcessMetric[],
  processIndex: ProcIndex,
  browserRendererPids: ReadonlySet<number>,
  daemonPid: number | null = getLocalDaemonPid(),
  hostPid: number = process.pid
): ElectronAppBuckets {
  const main = { cpu: 0, memory: 0, privateMemory: 0 }
  const renderer = { cpu: 0, memory: 0, privateMemory: 0 }
  const other = { cpu: 0, memory: 0, privateMemory: 0 }
  const browser = { cpu: 0, memory: 0, privateMemory: 0 }
  let hasBrowserProcesses = false

  const electronPids = new Set<number>()
  for (const proc of metrics) {
    if (electronPids.has(proc.pid)) {
      continue
    }
    electronPids.add(proc.pid)
    const row = processIndex.byPid.get(proc.pid)
    // Exited before the host sweep; Electron's working set is not the snapshot's memory metric.
    if (!row) {
      continue
    }
    const cpu = clampMemoryMetric(proc.cpu?.percentCPUUsage)
    const memoryBytes = clampMemoryMetric(row.memory)
    // Electron does not report helper-process commit; reuse the host sweep.
    const privateBytes = clampMemoryMetric(row.privateMemory)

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

    target.cpu += cpu
    target.memory += memoryBytes
    target.privateMemory += privateBytes
  }

  // A Node host (orcad) has no Electron metrics, so its own process is the app's main one.
  const nodeHost = metrics.length === 0 ? processIndex.byPid.get(hostPid) : undefined
  if (nodeHost) {
    electronPids.add(nodeHost.pid)
    main.cpu += nodeHost.cpu
    main.memory += nodeHost.memory
    main.privateMemory += clampMemoryMetric(nodeHost.privateMemory)
  }

  // The terminal daemon is detached from Electron, so getAppMetrics omits it; its PTY children stay with their worktrees.
  const daemon = daemonPid === null ? undefined : processIndex.byPid.get(daemonPid)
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
    hasBrowserProcesses
  }
}

const EMPTY_PIDS: ReadonlySet<number> = new Set()

export function readElectronAppMetrics(
  env: Pick<AppEnvironment, 'getAppMetrics' | 'getBrowserRendererPids'>,
  processIndex: ProcIndex,
  desktop?: DesktopMetrics,
  daemonPid = getLocalDaemonPid()
): ElectronAppBuckets & { claimed: Set<number> } {
  const mainPid = desktop?.mainPid ?? process.pid
  const metrics = desktop?.metrics ?? env.getAppMetrics()
  // Orca started from one of its own terminals is already counted as the app.
  const claimed = new Set([mainPid])
  if (desktop) {
    for (const metric of metrics) {
      claimed.add(metric.pid)
    }
    // Development backends can run outside Electron's utility process list.
    if (!claimed.has(process.pid)) {
      metrics.push({
        pid: process.pid,
        type: 'Utility',
        cpu: { percentCPUUsage: processIndex.byPid.get(process.pid)?.cpu }
      })
      claimed.add(process.pid)
    }
    if (daemonPid !== null) {
      claimed.add(daemonPid)
    }
  }
  const browserPids = desktop
    ? new Set(desktop.browserPids)
    : metrics.length > 0
      ? (env.getBrowserRendererPids?.() ?? EMPTY_PIDS)
      : EMPTY_PIDS
  return {
    ...bucketElectronMetrics(metrics, processIndex, browserPids, daemonPid, mainPid),
    claimed
  }
}
