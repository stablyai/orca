import { app } from 'electron'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { reportPreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import type { NativeHangTelemetry } from '../hang-watchdog/previous-native-hang-telemetry'
import { initObservability } from '../observability/index'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { track } from '../telemetry/client'
import { mainProcessState as state } from './main-process-state'

/** Starts main's local trace sink and reports any previous-launch hang marker; shared by both modes. */
export function initializeMainObservabilityAndHangReporting(): void {
  // Initialize the independent error-tracking sink before any IPC/runtime span; it enforces diagnostics/privacy gates internally.
  initObservability()
  recordDurableCrashBreadcrumb('main_process_lifecycle_started', {
    packaged: app.isPackaged,
    platform: process.platform
  })
  const previousHang = reportPreviousHangDetection(getCanonicalUserDataPath())
  state.hangDetection = previousHang.marker
  const { unrecoveredStall } = previousHang
  if (unrecoveredStall && state.crashReports) {
    const store = state.crashReports
    void import('../hang-watchdog/previous-unrecovered-stall-import')
      .then(({ trackUnrecoveredStallImport }) => {
        trackUnrecoveredStallImport(
          import('../hang-watchdog/unrecovered-stall-report')
            .then(async ({ importUnrecoveredStallReport }) =>
              (await importUnrecoveredStallReport(store, unrecoveredStall))
                ? unrecoveredStall.detectedAt
                : null
            )
            .catch((error) => {
              console.warn('[hang-watchdog] Failed to record unrecovered stall:', error)
              return null
            })
        )
      })
      .catch((error) => {
        console.warn('[hang-watchdog] Failed to load unrecovered stall tracker:', error)
      })
  }
  if (state.hangDetection) {
    const marker = state.hangDetection
    const report = (details: NativeHangTelemetry): void => {
      track('main_thread_hang_detected', {
        unresponsive_ms: Math.round(marker.unresponsiveMs),
        self_recovered: marker.selfRecovered,
        ...(marker.appVersion ? { detected_app_version: marker.appVersion } : {}),
        ...details
      })
    }
    if (process.platform === 'darwin') {
      void import('../hang-watchdog/previous-native-hang-telemetry')
        .then(({ readPreviousNativeHangTelemetry }) =>
          readPreviousNativeHangTelemetry(getCanonicalUserDataPath(), marker)
        )
        .then(report, () => report({}))
    } else {
      report({})
    }
  }
}
