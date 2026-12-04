import { app, dialog } from 'electron'
import { prepareEarlyMainUiLanguage, translateMain } from '../i18n/main-i18n'
import { formatProfileStateStartupFailure } from '../persistence/profile-state/startup/profile-state-startup-failure'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { mainProcessState as state } from './main-process-state'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { acquireOrcadInstanceLock } from '../orcad/instance-lock/orcad-instance-lock'
import { acquireDesktopProfileInstanceLock } from './profile-startup/desktop-profile-instance-lock'
import {
  fenceDaemonRuntimeOwner,
  onDaemonRuntimeOwnerLoss
} from '../daemon/transport/client/daemon-client-socket-connect'

/** False when orcad holds the profile; unlike a second desktop, nothing else would say why. */
export function acquireDesktopProfileLockOrExplain(userDataPath: string): boolean {
  const profileLock = acquireDesktopProfileInstanceLock(userDataPath, (path, hooks) =>
    acquireOrcadInstanceLock(path, { ...hooks, onExclusivityLost: fenceDaemonRuntimeOwner })
  )
  if (profileLock.state !== 'held') {
    return true
  }
  handleMainProcessPreflightFailure(
    new Error(profileLock.message),
    SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE
  )
  return false
}

onDaemonRuntimeOwnerLoss(() => {
  queueMicrotask(() => {
    console.error('[startup] The runtime no longer owns this profile; exiting.')
    app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
  })
})

/** Ends a failed preflight without showing a Linux dialog before Electron is ready. */
export function handleMainProcessPreflightFailure(error: unknown, exitCode = 1): void {
  const shouldShowDialog = !state.isServeMode && !isBackgroundLaunch()
  state.desktopActivationGate = null
  const admission = state.profileStateAdmission
  state.profileStateAdmission = undefined
  try {
    admission?.release()
  } catch (releaseError) {
    console.warn('[startup] Could not release profile state admission:', releaseError)
  }

  const showDialogAndExit = (): void => {
    try {
      // Built here so Linux reads the system-language catalog loaded after ready.
      const message =
        formatProfileStateStartupFailure(error, translateMain) ??
        (error instanceof Error ? error.message : String(error))
      dialog.showErrorBox(translateMain('startupFailure.title', 'Orca could not start'), message)
    } catch (dialogError) {
      console.warn('[startup] Could not show startup failure:', dialogError)
    } finally {
      app.exit(exitCode)
    }
  }
  if (process.platform === 'linux' && shouldShowDialog) {
    try {
      void app
        .whenReady()
        .then(prepareEarlyMainUiLanguage)
        .then(showDialogAndExit, () => app.exit(exitCode))
    } catch {
      app.exit(exitCode)
    }
  } else if (shouldShowDialog) {
    // Why: pre-ready exit must stay synchronous, so this can't await the lazily loaded catalog.
    showDialogAndExit()
  } else {
    app.exit(exitCode)
  }
}
