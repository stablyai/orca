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
import { isInstalledBundleReplaced } from './installed-bundle-replacement'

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
  isQuitting: isQuittingOrUpdating,
  registerRelaunch: () => relaunchApp('installed-bundle-replaced'),
  // Late-bound so modules that only import the quit path do not read app-relaunch at load.
  quitForRelaunch: () => quitForRegisteredRelaunch(),
  recordRendererExitBreadcrumb: () =>
    recordDurableCrashBreadcrumb('renderer_gone_installed_bundle_replaced')
})

// A cancelled updater deferral never reaches the normal renderer quit-veto handler.
if (process.platform === 'darwin') {
  deferredMacQuitCancelled.subscribe(() => {
    if (installedBundleRestart.isRestarting() && !isQuittingOrUpdating()) {
      installedBundleRestart.onQuitAborted()
    }
  })
}
