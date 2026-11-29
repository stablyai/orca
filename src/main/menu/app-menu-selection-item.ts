import { BrowserWindow, Menu, webContents } from 'electron'
import { isNativeBrowserPopupWindow } from '../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'
import { noticeNativeClipboardWrite } from '../window/clipboard/native-clipboard-write-notice'

export type AppMenuSelectionAction = 'copy' | 'select-all'

/** Native pages/popups own Edit actions; null leaves renderer surfaces to Orca. */
export function resolveNativeEditTarget(
  focusedWindow: Electron.BrowserWindow
): Electron.WebContents | null {
  const focusedContents = webContents.getFocusedWebContents() ?? focusedWindow.webContents
  return isNativeBrowserPopupWindow(focusedWindow) || focusedContents !== focusedWindow.webContents
    ? focusedContents
    : null
}

export function createAppMenuSelectionItem({
  action,
  label,
  isMac
}: {
  action: AppMenuSelectionAction
  label: string
  isMac: boolean
}): Electron.MenuItemConstructorOptions {
  return {
    label,
    ...(isMac ? { accelerator: action === 'copy' ? 'Command+C' : 'Command+A' } : {}),
    click: () => {
      const focusedWindow = BrowserWindow.getFocusedWindow()
      if (focusedWindow) {
        const nativeTarget = resolveNativeEditTarget(focusedWindow)
        if (nativeTarget) {
          if (action === 'copy') {
            nativeTarget.copy()
            noticeNativeClipboardWrite()
          } else {
            nativeTarget.selectAll()
          }
          return
        }
        focusedWindow.webContents.send('ui:appMenuSelectionAction', action)
        return
      }
      if (isMac) {
        Menu.sendActionToFirstResponder(action === 'copy' ? 'copy:' : 'selectAll:')
      }
    }
  }
}

/** Edit > Cut, as the `cut` role does, but counting a guest or popup cut so an older terminal retry yields. */
export function createAppMenuCutItem({
  label,
  isMac
}: {
  label: string
  isMac: boolean
}): Electron.MenuItemConstructorOptions {
  return {
    label,
    // Like Copy: off macOS, Ctrl+X stays with the focused page or terminal instead of the menu.
    ...(isMac ? { accelerator: 'Command+X' } : {}),
    click: () => {
      const focusedWindow = BrowserWindow.getFocusedWindow()
      if (!focusedWindow) {
        if (isMac) {
          Menu.sendActionToFirstResponder('cut:')
        }
        return
      }
      const nativeTarget = resolveNativeEditTarget(focusedWindow)
      if (nativeTarget) {
        nativeTarget.cut()
        noticeNativeClipboardWrite()
        return
      }
      // Orca's own window counts its cut through the DOM cut event.
      focusedWindow.webContents.cut()
    }
  }
}
