import { app, dialog } from 'electron'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { translateMain } from '../../i18n/main-i18n'
import {
  acceptUserForegroundRequest,
  isBackgroundLaunch
} from '../../window/activation/foreground-activation-policy'
import { appWindows } from '../../window/app-window-registry'
import { mainProcessState as state } from '../main-process-state'
import { installedBundleDialog } from './installed-bundle-dialog'
import { readInstalledBundleChange } from './installed-bundle-replacement'
import { installedBundleRestart, isQuittingOrUpdating } from './installed-bundle-restart'

let reopening = false

function canRestart(): boolean {
  return (
    !installedBundleRestart.isRestarting() && !isQuittingOrUpdating() && appWindows().length === 0
  )
}

async function reopen(): Promise<void> {
  const change = await readInstalledBundleChange()
  // After an update the old main process can open a blank window or lose the new renderer entirely.
  if (
    !change.changed ||
    !change.installedVersion ||
    change.installedVersion === change.runningVersion
  ) {
    if (!isQuittingOrUpdating() && !installedBundleRestart.isRestarting()) {
      state.desktopActivationGate?.requestActivation()
    }
    return
  }

  if (!canRestart() || isBackgroundLaunch()) {
    return
  }
  recordDurableCrashBreadcrumb('installed_bundle_replaced', {
    runningVersion: change.runningVersion,
    installedVersion: change.installedVersion
  })
  const detail = translateMain(
    'installedBundleReplaced.reopen',
    'Restart Orca to open a window. If you choose Later, Orca will keep running without a window.'
  )
  const { response } = await dialog.showMessageBox(installedBundleDialog(detail))
  if (response === 0 && canRestart()) {
    await installedBundleRestart.requestRestart()
  }
}

// A relaunch is already registered. The outgoing process can't deliver new opens to its replacement.
export function isWindowlessBundleRestarting(): boolean {
  return (
    process.platform === 'darwin' &&
    installedBundleRestart.isRestarting() &&
    appWindows().length === 0
  )
}

export function checkMacWindowReopen(userLaunch: boolean): boolean {
  if (
    process.platform !== 'darwin' ||
    !app.isPackaged ||
    state.isServeMode ||
    !state.hasOpenedMainWindow ||
    state.desktopActivationGate?.getState() !== 'ready' ||
    appWindows().length !== 0
  ) {
    return false
  }
  // Accept before reopen() starts: its restart prompt and window both depend on the launch policy.
  if (userLaunch && !installedBundleRestart.isRestarting() && !isQuittingOrUpdating()) {
    acceptUserForegroundRequest()
  }
  if (!reopening && !installedBundleRestart.isRestarting() && !isQuittingOrUpdating()) {
    reopening = true
    void reopen()
      .catch((error: unknown) => {
        // Leave the window closed so the next user activation can retry the restart.
        console.warn(
          '[app] Failed to reopen after an update:',
          error instanceof Error ? error.name : typeof error
        )
      })
      .finally(() => {
        reopening = false
      })
  }
  return true
}
