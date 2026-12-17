import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import {
  announceRuntimeRelaunch,
  relaunchApp,
  runBeforeRelaunchCleanup,
  scheduleAppRelaunchExit,
  setBeforeRelaunchHook
} from '../../startup/quit/app-relaunch'
import {
  isInstalledBundleReplaced,
  recordLaunchBundleIdentity
} from '../../startup/quit/installed-bundle-replacement'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { destroySystemTray } from '../../tray/system-tray'
import { createAutomaticRestartGuard } from './automatic-restart-guard'
import { isOrcaAppWindowRenderer, routeAppRestartRequest } from './app-restart-request'

export type AppRestartOptions = {
  onBeforeRelaunch?: () => void | Promise<void>
  onRelaunchCommitted?: () => void
  /** Only for app:relaunch, whose app.exit(0) is committed and skips will-quit. */
  onBeforeRelaunchExit?: () => void | Promise<void>
}

export function registerAppRestartHandlers(store: Store, options: AppRestartOptions): void {
  setBeforeRelaunchHook(options.onBeforeRelaunch)
  recordLaunchBundleIdentity()
  ipcMain.handle('app:relaunch', async () => {
    // Register first: a failure rejects the renderer before cleanup closes anything.
    relaunchApp('renderer-request')
    // Delay teardown so the renderer can paint Restarting after cleanup.
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    await runBeforeRelaunchCleanup(options.onBeforeRelaunchExit)
    scheduleAppRelaunchExit(store, () => {
      // app.exit skips both quit hooks.
      options.onRelaunchCommitted?.()
      destroySystemTray()
    })
  })

  ipcMain.handle(
    'app:isInstalledBundleReplaced',
    (event) => isOrcaAppWindowRenderer(event.sender) && isInstalledBundleReplaced()
  )

  const recovery = createAutomaticRestartGuard()
  ipcMain.on('app:chunkRecoveryHeld', (event, held: unknown) => {
    if (
      isOrcaAppWindowRenderer(event.sender) &&
      event.senderFrame === event.sender.mainFrame &&
      typeof held === 'boolean'
    ) {
      recovery.setHeld(event.sender, held)
    }
  })

  ipcMain.handle('app:restart', async (event, chunkRecovery: unknown) => {
    const automatic = chunkRecovery === true
    if (automatic) {
      recovery.assertAvailable()
    }
    const disposition = routeAppRestartRequest(event.sender, automatic)
    if (disposition === 'handed-to-main-window') {
      return disposition
    }
    if (automatic) {
      await recovery.restart(event.sender, options.onBeforeRelaunch)
    } else {
      relaunchApp('admin-restart')
      await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
      await announceRuntimeRelaunch()
      setTimeout(quitProcess, 150)
    }
    return disposition
  })
}
