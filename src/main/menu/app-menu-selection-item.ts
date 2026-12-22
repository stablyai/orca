import { BrowserWindow, Menu, shell, webContents } from 'electron'
import { clipboardCopyOrder } from '../window/clipboard/clipboard-copy-order'
import { isNativeBrowserPopupWindow } from '../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'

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
            if (!clipboardCopyOrder.copyNative(nativeTarget)) {
              shell.beep()
            }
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
        if (action === 'copy') {
          clipboardCopyOrder.published()
        }
      }
    }
  }
}
