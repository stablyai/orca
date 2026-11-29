import { resolveExpectedTeardownScope } from '../../crash-reporting/process-exits/expected-teardown-state'
import type { ExpectedTeardownScope } from '../../crash-reporting/process-exits/process-gone-classification'
import { isQuittingForUpdate } from '../../updater/updater-service-slot'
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
    isQuittingForUpdate: isQuittingForUpdate(),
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
