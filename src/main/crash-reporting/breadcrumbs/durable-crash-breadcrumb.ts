import {
  sanitizeCrashReportDetails,
  sanitizeCrashReportString
} from '../../../shared/crash-reporting/crash-report-redaction'
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import { drainActiveSinkAsync, flushActiveSink, startSpan } from '../../observability/tracer'
import { recordCoalescedCrashBreadcrumb, recordCrashBreadcrumb } from './crash-breadcrumb-store'
import { getMainProcessLifecycleIdentity } from '../process-exits/main-process-lifecycle-identity'

function buildLifecycleData(data?: CrashReportBreadcrumbData): CrashReportBreadcrumbData {
  // Main identity distinguishes renderer replacement from an app relaunch.
  return {
    ...(data ? sanitizeCrashReportDetails(data) : {}),
    ...getMainProcessLifecycleIdentity()
  }
}

function traceDurableBreadcrumb(
  name: string,
  data: CrashReportBreadcrumbData,
  failureCause?: string,
  flushMode: 'sync' | 'async' = 'async'
): void {
  const span = startSpan('crash.breadcrumb', {
    attributes: {
      kind: 'crash-breadcrumb',
      'breadcrumb.name': name,
      'breadcrumb.data': data
    }
  })
  if (failureCause) {
    span.fail(sanitizeCrashReportString(failureCause, 1_000))
  } else {
    span.end()
  }
  // Start draining without blocking main unless a fatal boundary explicitly requests sync flush.
  if (flushMode === 'async') {
    drainActiveSinkAsync()
  } else {
    flushActiveSink()
  }
}

export function recordDurableCrashBreadcrumb(
  name: string,
  data?: CrashReportBreadcrumbData,
  failureCause?: string,
  origin?: string,
  flushMode: 'sync' | 'async' = 'async'
): void {
  const sanitizedName = sanitizeCrashReportString(name)
  const lifecycleData = buildLifecycleData(data)
  recordCrashBreadcrumb(sanitizedName, lifecycleData, origin)
  traceDurableBreadcrumb(sanitizedName, lifecycleData, failureCause, flushMode)
}

/** Coalesce durable repeats to avoid a trace span and forced flush for every occurrence. */
export function recordCoalescedDurableCrashBreadcrumb({
  name,
  data,
  coalesceKey,
  minIntervalMs,
  origin,
  flushMode = 'async'
}: {
  name: string
  data?: CrashReportBreadcrumbData
  coalesceKey: string
  minIntervalMs: number
  origin?: string
  flushMode?: 'sync' | 'async'
}): void {
  const sanitizedName = sanitizeCrashReportString(name)
  const lifecycleData = buildLifecycleData(data)
  const coalesced = recordCoalescedCrashBreadcrumb({
    name: sanitizedName,
    data: lifecycleData,
    coalesceKey,
    minIntervalMs,
    ...(origin ? { origin } : {})
  })
  if (!coalesced) {
    return
  }
  traceDurableBreadcrumb(
    sanitizedName,
    coalesced.suppressedSinceLast > 0
      ? { ...lifecycleData, suppressedSinceLast: coalesced.suppressedSinceLast }
      : lifecycleData,
    undefined,
    flushMode
  )
}
