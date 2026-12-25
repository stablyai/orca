import type { AppProcessMetric } from '../../shared/app-lifecycle/app-environment'

/** `createdAt` tells processes apart that got the same pid. */
type ProcessCpu = { role: CpuRole; seconds: number; createdAt?: number }
export type CpuSnapshot = {
  /** Monotonic, in milliseconds. */
  at: number
  secondsByPid: ReadonlyMap<number, ProcessCpu>
}
export type CpuRole = 'main' | 'renderer' | 'gpu'
export type CpuPercentages = { windowMinutes: number } & Record<CpuRole, number>

const ROLES: Readonly<Record<string, CpuRole>> = {
  browser: 'main',
  tab: 'renderer',
  renderer: 'renderer',
  gpu: 'gpu'
}

function cumulativeCpuSeconds(metric: AppProcessMetric): number | null {
  const seconds = metric.cpu?.cumulativeCPUUsage
  return seconds !== undefined && Number.isFinite(seconds) ? seconds : null
}

/** Pages in the built-in browser are the user's, not Orca's. */
export function snapshotCpu(
  metrics: readonly AppProcessMetric[],
  browserPagePids: ReadonlySet<number>,
  at: number
): CpuSnapshot {
  const secondsByPid = new Map<number, ProcessCpu>()
  for (const metric of metrics) {
    const role = ROLES[metric.type?.toLowerCase() ?? '']
    const seconds = cumulativeCpuSeconds(metric)
    if (role && seconds !== null && !browserPagePids.has(metric.pid)) {
      secondsByPid.set(metric.pid, { role, seconds, createdAt: metric.creationTime })
    }
  }
  return { at, secondsByPid }
}

/** Null when the window is too short to say anything. Leaves out processes that ended within it. */
export function cpuPercentagesBetween(start: CpuSnapshot, end: CpuSnapshot): CpuPercentages | null {
  const elapsedSeconds = (end.at - start.at) / 1000
  const windowMinutes = Math.floor(elapsedSeconds / 60)
  if (windowMinutes < 1) {
    return null
  }
  const seconds = { main: 0, renderer: 0, gpu: 0 }
  for (const [pid, current] of end.secondsByPid) {
    const before = start.secondsByPid.get(pid)
    const sameProcess = before !== undefined && before.createdAt === current.createdAt
    seconds[current.role] += sameProcess ? current.seconds - before.seconds : current.seconds
  }
  const percent = (value: number): number => Math.round((value / elapsedSeconds) * 1000) / 10
  return {
    windowMinutes,
    main: percent(seconds.main),
    renderer: percent(seconds.renderer),
    gpu: percent(seconds.gpu)
  }
}
