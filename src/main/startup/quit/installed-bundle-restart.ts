import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  deferredMacQuitCancelled,
  isNativeUpdateInstallUnderWay,
  isQuittingForUpdate
} from '../../updater/updater-service-slot'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { mainProcessState as state } from '../main-process-state'
import { quitForRegisteredRelaunch, relaunchApp } from './app-relaunch'
import { createInstalledBundleRestartGate } from './installed-bundle-restart-gate'
import {
  isInstalledBundleIncomplete,
  isInstalledBundleReplaced,
  waitForInstalledBundle
} from './installed-bundle-replacement'

// Copying the bundle takes seconds; past this, hand back to normal recovery and its prompt.
const INCOMPLETE_BUNDLE_WAIT_MS = 30_000

export function isQuittingOrUpdating(): boolean {
  return (
    state.isQuitting ||
    isQuittingForUpdate() ||
    isNativeUpdateInstallUnderWay() ||
    isSystemSessionEnding()
  )
}

export const installedBundleRestart = createInstalledBundleRestartGate({
  isInstalledBundleReplaced: () => isInstalledBundleReplaced(),
  isInstalledBundleIncomplete,
  waitForInstalledBundle: () => waitForInstalledBundle(INCOMPLETE_BUNDLE_WAIT_MS),
  isQuitting: isQuittingOrUpdating,
  registerRelaunch: (reason) => relaunchApp(reason),
  // Late-bound so modules that only import the quit path do not read app-relaunch at load.
  quitForRelaunch: () => quitForRegisteredRelaunch(),
  recordRendererExitBreadcrumb: () =>
    recordDurableCrashBreadcrumb('renderer_gone_installed_bundle_replaced'),
  recordIncompleteBundleBreadcrumb: () =>
    recordDurableCrashBreadcrumb('renderer_gone_installed_bundle_incomplete')
})

// A cancelled updater deferral never reaches the normal renderer quit-veto handler.
if (process.platform === 'darwin') {
  deferredMacQuitCancelled.subscribe(() => {
    if (installedBundleRestart.isRestarting() && !isQuittingOrUpdating()) {
      installedBundleRestart.onQuitAborted()
    }
  })
}
