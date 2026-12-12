import { resolveExpectedTeardownScope } from '../../crash-reporting/process-exits/expected-teardown-state'
import {
  childProcessNames,
  shouldRecordProcessGoneCrash,
  type ExpectedTeardownScope
} from '../../crash-reporting/process-exits/process-gone-classification'
import {
  DEFAULT_PROCESS_GONE_DEDUPE_WINDOW_MS,
  getProcessGoneDedupeKey
} from '../../crash-reporting/process-exits/process-gone-dedupe'
import { recordCoalescedDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { rendererCrashBreadcrumbOrigin } from '../../../shared/crash-reporting/crash-breadcrumb-origin'
import { isCrashReportReason } from '../../../shared/crash-reporting/crash-reporting'
import { isNativeUpdateInstallUnderWay } from '../../updater/updater-service-slot'
import { mainProcessState as state } from '../main-process-state'

export function markExpectedRendererReload(webContentsId: number, durationMs = 10_000): void {
  state.expectedRendererReload.mark(webContentsId, durationMs)
}

export function clearExpectedRendererReload(webContentsId?: number): void {
  state.expectedRendererReload.clear(webContentsId)
}

export function getExpectedTeardownScope(
  webContentsId?: number,
  includeSystemSessionEnd = true
): ExpectedTeardownScope {
  return resolveExpectedTeardownScope({
    isQuitting: state.isQuitting,
    // Preflight and deferred macOS staging leave Orca live; only native install tears down processes.
    isQuittingForUpdate: isNativeUpdateInstallUnderWay(),
    isExpectedRendererReload:
      webContentsId !== undefined && state.expectedRendererReload.matches(webContentsId),
    includeSystemSessionEnd
  })
}

export function markRecoveryReloadInFlight(webContentsId: number, durationMs = 10_000): void {
  state.recoveryReloadInFlight.mark(webContentsId, durationMs)
}

export function isRecoveryReloadInFlight(webContentsId: number): boolean {
  // Consume once for recovery did-finish-load so later genuine reloads still sweep orphaned PTYs.
  return state.recoveryReloadInFlight.matches(webContentsId, { consume: true })
}

export function recordProcessGoneCrash(
  source: 'renderer' | 'child',
  processType: string,
  reason: string,
  exitCode: number | null,
  details: Record<string, unknown>,
  webContentsId?: number
): void {
  // Capture teardown scope and store synchronously before awaiting the recorder module.
  const crashReports = state.crashReports
  const expectedTeardown = getExpectedTeardownScope(webContentsId)
  const names = childProcessNames(details)
  if (
    isCrashReportReason(reason) &&
    shouldRecordProcessGoneCrash({
      platform: process.platform,
      source,
      processType,
      ...names,
      reason,
      exitCode,
      expectedTeardown
    })
  ) {
    // Async drain keeps envelope capture off recovery scheduling's synchronous disk path.
    recordCoalescedDurableCrashBreadcrumb({
      name: 'process_gone_envelope',
      data: { source, processType, reason, exitCode, expectedTeardown },
      coalesceKey: `process-gone-envelope:${getProcessGoneDedupeKey(source, processType, reason, exitCode, webContentsId)}`,
      minIntervalMs: DEFAULT_PROCESS_GONE_DEDUPE_WINDOW_MS,
      flushMode: 'async',
      ...(webContentsId === undefined
        ? {}
        : { origin: rendererCrashBreadcrumbOrigin(webContentsId) })
    })
  }
  void import('../../crash-reporting/process-exits/process-gone-recorder')
    .then(({ recordProcessGoneCrash: recordProcessGoneCrashEvent }) =>
      recordProcessGoneCrashEvent(crashReports, {
        source,
        processType,
        reason,
        exitCode,
        expectedTeardown,
        details,
        ...(webContentsId !== undefined ? { webContentsId } : {})
      })
    )
    .catch((error: unknown) =>
      console.warn('[crash-reporting] failed to load process-gone recorder:', error)
    )
}
