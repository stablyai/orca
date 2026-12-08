import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import { admitTabPopoutTarget } from '../../../shared/app-lifecycle/windows/tab-popout-types'
import {
  createOrFocusTabPopoutWindow,
  dockTabPopoutWindow,
  isTabPopoutRenderer,
  listOpenTabPopoutIds
} from '../../window/tab-popout-window'
import { getTrustedUIRendererWindow, isTrustedUIRenderer } from '../ui'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'

export function registerTabPopoutHandlers(
  store: Store,
  keybindings?: KeybindingService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const nativeSettings = createStoreNativeSettingsProjection(store)
  if (ipc === ipcMain) {
    ipcMain.removeHandler('tabPopout:open')
    ipcMain.removeHandler('tabPopout:dock')
    ipcMain.removeHandler('tabPopout:list')
  }

  ipc.handle('tabPopout:open', (event, rawTarget: unknown): boolean => {
    if (!isTrustedUIRenderer(event.sender)) {
      return false
    }
    const target = admitTabPopoutTarget(rawTarget)
    if (!target) {
      return false
    }
    createOrFocusTabPopoutWindow(target, nativeSettings, {
      getKeybindings: () => keybindings?.getOverrides()
    })
    return true
  })

  ipc.handle('tabPopout:dock', (event, tabId: unknown): boolean => {
    if (!isTrustedUIRenderer(event.sender) && !isTabPopoutRenderer(event.sender)) {
      return false
    }
    if (typeof tabId !== 'string' || tabId.length === 0) {
      return false
    }
    const docked = dockTabPopoutWindow(tabId)
    if (docked && !isBackgroundLaunch()) {
      const mainWindow = getTrustedUIRendererWindow()
      if (mainWindow && !mainWindow.isDestroyed()) {
        safelyRevealWindow(mainWindow)
      }
    }
    return docked
  })

  ipc.handle('tabPopout:list', (event): string[] => {
    if (!isTrustedUIRenderer(event.sender) && !isTabPopoutRenderer(event.sender)) {
      return []
    }
    return listOpenTabPopoutIds()
  })
}
