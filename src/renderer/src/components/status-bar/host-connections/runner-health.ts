import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { isDiskAlmostFull } from '../../../../../shared/diagnostics/perf-notice-signals'

const RAM_CEILING_BYTES = 16 * 1024 ** 3
const RAM_FLAG_RATIO = 0.8

/** A null field means the server did not report it; never substitute a guess. */
export type RunnerHealth = {
  cpuLoadPercent: number | null
  ram: { usedBytes: number; ceilingBytes: number; high: boolean } | null
  disk: { freeBytes: number; low: boolean } | null
  activeWorkers: number | null
  daemonMemoryBytes: number | null
}

function measured(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function deriveRunnerHealth(snapshot: MemorySnapshot | null): RunnerHealth {
  const total = measured(snapshot?.host.totalMemory)
  const available = measured(snapshot?.host.availableMemory)
  const load = measured(snapshot?.host.loadAverage1m)
  const cores = measured(snapshot?.host.cpuCoreCount)
  const freeBytes = measured(snapshot?.host.disk?.freeBytes)
  const totalBytes = measured(snapshot?.host.disk?.totalBytes)
  let ram: RunnerHealth['ram'] = null
  if (total && available !== null && available <= total) {
    const usedBytes = total - available
    const ceilingBytes = Math.min(total, RAM_CEILING_BYTES)
    ram = { usedBytes, ceilingBytes, high: usedBytes / ceilingBytes > RAM_FLAG_RATIO }
  }
  return {
    // Why > 0: Windows has no load average and reports 0.
    cpuLoadPercent: load && cores ? (load / cores) * 100 : null,
    ram,
    disk:
      freeBytes !== null && totalBytes
        ? { freeBytes, low: isDiskAlmostFull({ freeBytes, totalBytes }) }
        : null,
    activeWorkers: snapshot
      ? snapshot.worktrees.reduce((count, worktree) => count + worktree.sessions.length, 0)
      : null,
    daemonMemoryBytes: measured(snapshot?.daemonMemory)
  }
}
