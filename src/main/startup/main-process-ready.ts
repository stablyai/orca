import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { BrowserHubClosedError } from '../browser/hub/browser-hub-loader'
import { mainProcessState as state } from './main-process-state'
import { markHostShuttingDown } from './quit/host-shutdown-state'
import { recordLaunchBundleIdentity } from './quit/installed-bundle-replacement'
import { quitTeardownStartGate } from './quit/quit-teardown-start-gate'
import { releaseDesktopActivationAfter } from './serve-launch/serve-desktop-activation'
import type { MainProcessRuntimeLaunchOptions } from './runtime-startup/main-process-runtime-launch'

export async function initializeMainProcessReady(
  launchOptions: MainProcessRuntimeLaunchOptions
): Promise<void> {
  // Sample before the ownership fork so backend-owned launches keep a same-version swap baseline.
  recordLaunchBundleIdentity()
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
      { initializeMainProcessRuntimeLaunch },
      { initializeMainProcessI18nAndMenu }
    ] = await Promise.all([
      import('./main-process-ready-foundation'),
      import('./main-process-ready-runtime'),
      import('./runtime-startup/main-process-runtime-launch'),
      import('./main-window/main-process-i18n-menu')
    ])
    await initializeReadyFoundation()
    await state.wslMoveStartupRewriteReady
    // COMPAT(win-onehop-bridge): remove once SignPath->Azure switch completes and bridge release B is retired.
    // Note: ORCA_DESKTOP_CORE_OWNER=backend returns above; mirror this hook there if backend mode becomes default before B.
    if (process.platform === 'win32' && !state.isServeMode) {
      try {
        const { app } = await import('electron')
        const { isWindowsBridgeOneHopEnabled, readPreBridgeUpdateOrigin } =
          await import('../updater/windows-bridge-onehop/config')
        const originVersion =
          app.isPackaged && isWindowsBridgeOneHopEnabled()
            ? await readPreBridgeUpdateOrigin(process.resourcesPath)
            : null
        if (originVersion) {
          const { runWindowsBridgeOneHopStartup } =
            await import('../updater/windows-bridge-onehop/startup')
          if ((await runWindowsBridgeOneHopStartup(originVersion)) === 'installing') {
            return
          }
        }
      } catch (error) {
        console.warn('[updater] Windows bridge one-hop startup failed open:', error)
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
    if (quitTeardownStartGate.hasStarted() && error instanceof BrowserHubClosedError) {
      return
    }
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
