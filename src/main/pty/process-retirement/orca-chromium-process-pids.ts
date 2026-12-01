import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { recordCoalescedDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'

function isElectronRuntime(): boolean {
  return typeof process.versions?.electron === 'string' && process.versions.electron.length > 0
}

/**
 * Guard Windows PID-based kills; callers still fall back to handle-based root termination on refusal.
 * Returns null when Chromium metrics cannot be read so PID-based tree kills fail closed.
 * Daemon/Node hosts have no Chromium metrics and return an empty set, relying on their own ancestry guards.
 */
export function readOrcaChromiumProcessPids(): ReadonlySet<number> | null {
  if (!hasAppEnvironment()) {
    return isElectronRuntime() ? null : new Set()
  }
  try {
    const metrics = getAppEnvironment().getAppMetrics()
    if (!Array.isArray(metrics)) {
      recordUnreadableOwnChromiumMetrics(new Error('getAppMetrics returned a non-array'))
      return null
    }
    const pids = metrics
      .map((metric) => metric.pid)
      .filter((pid) => Number.isInteger(pid) && pid > 0)
    // Electron main always includes its own browser process; an empty list means metrics are unavailable.
    if (isElectronRuntime() && pids.length === 0) {
      recordUnreadableOwnChromiumMetrics(
        new Error('getAppMetrics returned no Electron process PIDs')
      )
      return null
    }
    return new Set(pids)
  } catch (error) {
    recordUnreadableOwnChromiumMetrics(error)
    return null
  }
}

// Repeated kill attempts must not flood the shared breadcrumb ring when metrics remain unreadable.
const UNREADABLE_METRICS_COALESCE_MS = 60_000

function recordUnreadableOwnChromiumMetrics(error: unknown): void {
  try {
    recordCoalescedDurableCrashBreadcrumb({
      name: 'own_chromium_pids_unreadable',
      data: { cause: error instanceof Error ? error.message : String(error) },
      coalesceKey: 'own-chromium-pids-unreadable',
      minIntervalMs: UNREADABLE_METRICS_COALESCE_MS
    })
  } catch {
    // Diagnostic failures must not interrupt callers’ termination paths.
  }
}
