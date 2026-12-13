import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { mainProcessState as state } from './main-process-state'
import { markHostShuttingDown } from './quit/host-shutdown-state'
import { releaseDesktopActivationAfter } from './serve-launch/serve-desktop-activation'
import type { MainProcessRuntimeLaunchOptions } from './runtime-startup/main-process-runtime-launch'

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
    if (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && !state.isServeMode) {
      const { initializeBackendOwnedMainProcessReady } =
        await import('./main-process-ready-backend')
      await initializeBackendOwnedMainProcessReady(options)
      return
    }
    const [
      { initializeReadyFoundation },
      { initializeReadyRuntimeServices },
      { initializeMainProcessRuntimeLaunch }
    ] = await Promise.all([
      import('./main-process-ready-foundation'),
      import('./main-process-ready-runtime'),
      import('./runtime-startup/main-process-runtime-launch')
    ])
    await initializeReadyFoundation()
    await state.wslMoveStartupRewriteReady
    if (process.platform === 'win32' && !state.isServeMode) {
      const { runWindowsBridgeOneHopStartup } =
        await import('../updater/windows-bridge-onehop/startup')
      if ((await runWindowsBridgeOneHopStartup()) === 'installing') {
        return
      }
    }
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
    // Stop any started runtime backend before releasing profile admission.
    await state.backend?.stop().catch(() => {})
    state.backend = null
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
