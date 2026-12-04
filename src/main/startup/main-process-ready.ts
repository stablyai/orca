import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { mainProcessState as state } from './main-process-state'
import { markHostShuttingDown } from './quit/host-shutdown-state'
import { initializeReadyFoundation } from './main-process-ready-foundation'
import { initializeReadyRuntimeServices } from './main-process-ready-runtime'
import { releaseDesktopActivationAfter } from './serve-launch/serve-desktop-activation'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import {
  daemonRuntimeOwner,
  fenceDaemonRuntimeOwner,
  installDaemonRuntimeOwnerVerification
} from '../daemon/launch/daemon-runtime-ownership'
import { acquireRuntimeOwnerLock } from './profile-startup/runtime-owner-lock'
import {
  initializeMainProcessRuntimeLaunch,
  type MainProcessRuntimeLaunchOptions
} from './runtime-startup/main-process-runtime-launch'

export async function initializeMainProcessReady(
  launchOptions: MainProcessRuntimeLaunchOptions
): Promise<void> {
  const options: MainProcessRuntimeLaunchOptions = {
    ...launchOptions,
    openMainWindow: releaseDesktopActivationAfter(
      state.desktopActivationGate,
      launchOptions.openMainWindow
    )
  }
  try {
    const lock = await acquireRuntimeOwnerLock(getCanonicalUserDataPath(), fenceDaemonRuntimeOwner)
    installDaemonRuntimeOwnerVerification(lock.verify)
    daemonRuntimeOwner.throwIfAborted()
    await initializeReadyFoundation()
    await state.wslMoveStartupRewriteReady
    await initializeReadyRuntimeServices()
    // Window creation can proceed while translations and the native menu initialize.
    const i18nAndMenuReady = initializeMainProcessI18nAndMenu()
    state.mainProcessI18nReady = i18nAndMenuReady.catch(() => {})
    // Join both branches before cleanup can close the profile writer.
    const results = await Promise.allSettled([
      i18nAndMenuReady,
      initializeMainProcessRuntimeLaunch(options)
    ])
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  } catch (error) {
    // Startup now exits after failure; reopening would use a closing profile writer.
    markHostShuttingDown()
    state.desktopActivationGate = null
    const { closeDesktopCoreAfterStartupFailure } =
      await import('../core-desktop/desktop-core-startup-failure')
    await closeDesktopCoreAfterStartupFailure(state.core, {
      store: state.store,
      releaseAdmission: () => {
        state.profileStateAdmission?.release()
        state.profileStateAdmission = undefined
      }
    })
    throw error
  }
}
