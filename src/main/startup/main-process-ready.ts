import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { mainProcessState as state } from './main-process-state'
import { markHostShuttingDown } from './quit/host-shutdown-state'
import { initializeReadyFoundation } from './main-process-ready-foundation'
import { initializeReadyRuntimeServices } from './main-process-ready-runtime'
import { acquireRuntimeOwnerLockOrExplain } from './main-process-preflight-failure'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { fenceDaemonOwnershipLoss } from '../daemon/providers/lifecycle/daemon-provider-state'
import { releaseDesktopActivationAfter } from './serve-launch/serve-desktop-activation'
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
    // Acquire the kernel-released runtime-owner lock before the Store loads or any DaemonClient is created.
    if (
      !(await acquireRuntimeOwnerLockOrExplain(getCanonicalUserDataPath(), () => {
        console.error('[runtime-owner] Lost the runtime-owner lock; disconnecting from daemon.')
        fenceDaemonOwnershipLoss()
      }))
    ) {
      return
    }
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
    // Fence daemon connections immediately; locks stay held until process exit so a recovery dialog cannot overlap a new owner.
    fenceDaemonOwnershipLoss()
    throw error
  }
}
