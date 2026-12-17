import { ipcMain, webContents } from 'electron'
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
import { automaticRestart } from '../../startup/quit/automatic-restart-guard'
import { installedBundleRestart } from '../../startup/quit/installed-bundle-restart'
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

  ipcMain.on('app:chunkRecoveryHeld', (event, held: unknown) => {
    if (
      isOrcaAppWindowRenderer(event.sender) &&
      event.senderFrame === event.sender.mainFrame &&
      typeof held === 'boolean'
    ) {
      automaticRestart.setHeld(event.sender, held)
    }
  })

  ipcMain.handle('app:restart', async (event, id: unknown, requesterId: unknown) => {
    const { sender } = event
    let automatic
    if (id !== undefined) {
      if (typeof id !== 'string' || !id || event.senderFrame !== sender.mainFrame) {
        throw new Error('Invalid recovery request')
      }
      automaticRestart.assertAvailable()
      automatic = { id, requesterId: typeof requesterId === 'number' ? requesterId : sender.id }
    }
    const disposition = routeAppRestartRequest(sender, automatic)
    if (disposition === 'handed-to-main-window') {
      return disposition
    }
    if (automatic) {
      const { id, requesterId } = automatic
      const requester = requesterId === sender.id ? sender : webContents.fromId(requesterId)
      if (!requester || !isOrcaAppWindowRenderer(requester)) {
        throw new Error('Automatic chunk recovery withdrawn')
      }
      await installedBundleRestart.requestRestart((register, assertActive) =>
        automaticRestart.restart(register, assertActive, { sender, requester, id })
      )
    } else {
      relaunchApp('admin-restart')
      await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
      await announceRuntimeRelaunch()
      setTimeout(quitProcess, 150)
    }
    return disposition
  })
}
