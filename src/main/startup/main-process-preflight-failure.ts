import { app, dialog } from 'electron'
import { hasAppEnvironment, setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { ElectronAppEnvironment } from '../host/electron-app-environment'
import { prepareEarlyMainUiLanguage, translateMain } from '../i18n/main-i18n'
import { formatProfileStateStartupFailure } from '../persistence/profile-state/startup/profile-state-startup-failure'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { mainProcessState as state } from './main-process-state'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { errorMessage } from '../../shared/errors/error-message'
import { setJournalRetirementDesktop } from '../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-desktop'
import {
  acquireDesktopProfileInstanceLock,
  setDesktopProfileTelemetryOwner
} from './profile-startup/desktop-profile-instance-lock'

/** False when orcad holds the profile; unlike a second desktop, nothing else would say why. */
export function acquireDesktopProfileLockOrExplain(userDataPath: string): boolean {
  const profileLock = acquireDesktopProfileInstanceLock(userDataPath)
  if (profileLock.state === 'acquired') {
    if (!state.isServeMode) {
      setDesktopProfileTelemetryOwner(userDataPath)
    }
    // Until guest detection succeeds, retirement has no desktop permission.
    void setJournalRetirementDesktop(profileLock.lock, app.isPackaged, state.isServeMode).catch(
      () => {}
    )
  }
  if (profileLock.state !== 'held') {
    return true
  }
  handleMainProcessPreflightFailure(
    new Error(profileLock.message),
    SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE
  )
  return false
}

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
      const message = formatProfileStateStartupFailure(error, translateMain) ?? errorMessage(error)
      dialog.showErrorBox(translateMain('startupFailure.title', 'Orca could not start'), message)
    } catch (dialogError) {
      console.warn('[startup] Could not show startup failure:', dialogError)
    } finally {
      app.exit(exitCode)
    }
  }
  if (process.platform === 'linux' && shouldShowDialog) {
    try {
      if (!hasAppEnvironment()) {
        setAppEnvironment(new ElectronAppEnvironment())
      }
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
