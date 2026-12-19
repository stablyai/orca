type AutomationUsageScanAttempts = {
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
}

type AutomationUsageScanAccess<ScanState> = {
  refresh: (force: boolean) => Promise<ScanState>
  getState: () => { scanState: AutomationUsageScanAttempts }
  isScanning: () => boolean
}

/** Attribution needs one scan attempt that started after the run ended, regardless of success; a scan
 *  that started earlier may have read the transcript before the run's last response, and
 *  outcome-based forcing would retry failing scans forever. */
function shouldForceAutomationUsageScan(
  scanState: AutomationUsageScanAttempts,
  completedAt: number,
  isScanning: boolean
): boolean {
  // An in-flight scan is unfinished; force joins its shared promise instead of returning stale data through refresh(false).
  return isScanning || (scanState.lastScanStartedAt ?? 0) < completedAt
}

/** Refreshes until a scan that started after the run ended has finished. */
export async function refreshForAutomationUsageAttribution<ScanState>(
  access: AutomationUsageScanAccess<ScanState>,
  completedAt: number
): Promise<ScanState> {
  const scanState = await access.refresh(
    shouldForceAutomationUsageScan(access.getState().scanState, completedAt, access.isScanning())
  )
  // A forced refresh joins a scan already in flight, which may have started before the run ended; a
  // scan started since is not finished, and the sessions are still the last scan's.
  if (access.isScanning() || (access.getState().scanState.lastScanStartedAt ?? 0) < completedAt) {
    return access.refresh(true)
  }
  return scanState
}
