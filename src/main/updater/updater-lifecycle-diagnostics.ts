import type { CrashReportBreadcrumbData } from '../../shared/crash-reporting/crash-reporting'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'

export function recordUpdaterLifecycle(
  event: string,
  data?: CrashReportBreadcrumbData,
  options?: { level?: 'info' | 'warn' | 'error'; message?: string; flushMode?: 'sync' | 'async' }
): void {
  // Persist update relaunches alongside renderer recovery so support can distinguish them.
  recordDurableCrashBreadcrumb(`updater_${event}`, data, undefined, undefined, options?.flushMode)
  const suffix = data && Object.keys(data).length > 0 ? ` ${JSON.stringify(data)}` : ''
  console[options?.level ?? 'info'](`[updater] ${options?.message ?? event}${suffix}`)
}
