import { app, dialog } from 'electron'
import { prepareEarlyMainUiLanguage, translateMain } from '../i18n/main-i18n'
import { formatProfileStateStartupFailure } from '../persistence/profile-state/startup/profile-state-startup-failure'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { mainProcessState as state } from './main-process-state'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { acquireDesktopProfileInstanceLock } from './profile-startup/desktop-profile-instance-lock'
import { fenceDaemonOwnershipLoss } from '../daemon/providers/lifecycle/daemon-provider-state'
import {
  acquireRuntimeOwnerLock,
  type AcquireRuntimeOwnerLockOptions
} from './profile-startup/runtime-owner-lock'

/** False when the profile lock cannot be acquired; every lock error blocks activation. */
export function acquireDesktopProfileLockOrExplain(userDataPath: string): boolean {
  const profileLock = acquireDesktopProfileInstanceLock(userDataPath, undefined, undefined, () => {
    console.error('[single-instance] Lost the shared profile lock; fencing daemon connections.')
    fenceDaemonOwnershipLoss()
  })
  if (profileLock.state === 'acquired') {
    state.profileInstanceLock = profileLock.lock
    return true
  }
  handleMainProcessPreflightFailure(
    new Error(profileLock.message),
    profileLock.state === 'held' ? SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE : 1
  )
  return false
}

/** False when another live owner holds the kernel-released runtime-owner lock or lock acquisition fails. */
export async function acquireRuntimeOwnerLockOrExplain(
  userDataPath: string,
  options?: AcquireRuntimeOwnerLockOptions
): Promise<boolean> {
  const ownerLock = await acquireRuntimeOwnerLock(userDataPath, options)
  if (ownerLock.state === 'acquired') {
    state.runtimeOwnerLock = ownerLock.lock
    return true
  }
  handleMainProcessPreflightFailure(
    new Error(ownerLock.message),
    ownerLock.code === 'held' ? SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE : 1
  )
  return false
}

export function releaseMainProcessInstanceLocks(): void {
  const runtimeOwnerLock = state.runtimeOwnerLock
  state.runtimeOwnerLock = null
  try {
    runtimeOwnerLock?.release()
  } catch (releaseError) {
    console.warn('[startup] Could not release runtime-owner lock:', releaseError)
  }
  const profileLock = state.profileInstanceLock
  state.profileInstanceLock = null
  try {
    profileLock?.release()
  } catch (releaseError) {
    console.warn('[startup] Could not release profile instance lock:', releaseError)
  }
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
  releaseMainProcessInstanceLocks()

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
