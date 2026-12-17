import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  isNativeUpdateInstallUnderWay,
  isQuittingForUpdate
} from '../../updater/updater-service-slot'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { mainProcessState as state } from '../main-process-state'
import { quitForRegisteredRelaunch, relaunchApp } from './app-relaunch'
import { automaticRestart } from './automatic-restart-guard'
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
  restartAfterExit: (register, assertActive) => automaticRestart.restart(register, assertActive),
  // Late-bound so modules that only import the quit path do not read app-relaunch at load.
  quitForRelaunch: () => quitForRegisteredRelaunch(),
  recordRendererExitBreadcrumb: () =>
    recordDurableCrashBreadcrumb('renderer_gone_installed_bundle_replaced')
})
