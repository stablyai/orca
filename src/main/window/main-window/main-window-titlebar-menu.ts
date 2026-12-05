import { ipcMain, Menu, type BrowserWindow } from 'electron'
import { translateMain } from '../../i18n/main-i18n'

const showTitlebarMenuChannel = 'window:showTitlebarMenu'

function popupTitlebarMenu(mainWindow: BrowserWindow): void {
  if (mainWindow.isDestroyed()) {
    return
  }
  const maximized = mainWindow.isMaximized()
  Menu.buildFromTemplate([
    {
      label: translateMain('keybindings.title.tabReopenClosed', 'Reopen closed tab'),
      click: () => {
        if (!mainWindow.isDestroyed()) {
          mainWindow.webContents.send('ui:reopenClosedTab')
        }
      }
    },
    { type: 'separator' },
    {
      label: translateMain('auto.App.66f0a552e5', 'Restore'),
      enabled: maximized,
      click: () => mainWindow.unmaximize()
    },
    {
      label: translateMain('auto.App.bbb7f90669', 'Minimize'),
      enabled: mainWindow.isMinimizable(),
      click: () => mainWindow.minimize()
    },
    {
      label: translateMain('auto.App.c9d6f98459', 'Maximize'),
      enabled: !maximized && mainWindow.isMaximizable(),
      click: () => mainWindow.maximize()
    },
    { type: 'separator' },
    {
      label: translateMain('auto.App.e960d18540', 'Close'),
      ...(process.platform === 'win32'
        ? { accelerator: 'Alt+F4', registerAccelerator: false }
        : {}),
      // Same path as the native system-menu Close, so close confirmation and the tray guard still run.
      click: () => mainWindow.close()
    }
  ]).popup({ window: mainWindow })
}

// Hidden native chrome leaves only the OS system menu on the titlebar; this keeps its window items and adds reopen.
export function installMainWindowTitlebarMenu(mainWindow: BrowserWindow): () => void {
  const onSystemContextMenu = (event: Electron.Event): void => {
    event.preventDefault()
    popupTitlebarMenu(mainWindow)
  }
  // Drag regions turn no-drag while a terminal owns focus, so the renderer asks for the same menu.
  const onRendererRequest = (event: Electron.IpcMainEvent): void => {
    if (event.sender === mainWindow.webContents) {
      popupTitlebarMenu(mainWindow)
    }
  }
  mainWindow.on('system-context-menu', onSystemContextMenu)
  ipcMain.on(showTitlebarMenuChannel, onRendererRequest)
  return () => {
    mainWindow.removeListener('system-context-menu', onSystemContextMenu)
    ipcMain.removeListener(showTitlebarMenuChannel, onRendererRequest)
  }
}
