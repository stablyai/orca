import { app, ipcMain } from 'electron'
import { ensureWslMoveStartupRegisteredInMain } from '../../persistence/moving-wsl-projects/startup/wsl-move-main-registration'
import {
  appWindowByKey,
  fullAppWindows,
  mainWindow,
  mainWindowWebContents
} from '../../window/app-window-registry'
import { sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import { restartToFinishMove } from './restart-to-finish-move'
import { connectWslMoveHost } from './wsl-move-host-wiring'
import { wslMoveReloadableWindow } from './wsl-move-reloadable-window'
import { wslMoveUserPresence } from './wsl-move-user-away'
import type { WslMovePorts } from './wsl-move-windows'

export function wslMoveMainPorts(): WslMovePorts {
  return {
    registrar: ipcMain,
    restart: restartToFinishMove,
    userDataPath: app.getPath('userData'),
    appVersion: () => app.getVersion(),
    ensureStartup: ensureWslMoveStartupRegisteredInMain,
    connectHost: connectWslMoveHost,
    windows: {
      isMainWindow: (senderId) => mainWindowWebContents()?.id === senderId,
      mainWindow,
      fullAppWindows,
      windowByKey: (key) => appWindowByKey(key)?.window,
      sendToMainWindow,
      sendToAllFullWindows,
      replies: ipcMain,
      reloadableWindow: (contents) => wslMoveReloadableWindow(contents, ipcMain),
      presence: wslMoveUserPresence
    }
  }
}
