import { BrowserWindow, Menu, webContents } from 'electron'
import {
  APP_MENU_SELECTION_ACTION_METHODS,
  type AppMenuSelectionAction
} from '#shared/ui-chrome/app-menu-selection-action'
import { isNativeBrowserPopupWindow } from '../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'
import { translateMain } from '../i18n/main-i18n'
import { senderIs } from '../window/app-window-registry'

/** Native pages/popups and the space and Activity windows, which have no menu listener, own Edit actions; null leaves renderer surfaces to Orca. */
export function resolveNativeEditTarget(
  focusedWindow: Electron.BrowserWindow
): Electron.WebContents | null {
  const focusedContents = webContents.getFocusedWebContents() ?? focusedWindow.webContents
  return isNativeBrowserPopupWindow(focusedWindow) ||
    senderIs(focusedWindow.webContents, 'space') ||
    senderIs(focusedWindow.webContents, 'activity') ||
    focusedContents !== focusedWindow.webContents
    ? focusedContents
    : null
}

const MAC_ACCELERATORS: Record<AppMenuSelectionAction, string> = {
  copy: 'Command+C',
  'select-all': 'Command+A',
  undo: 'Command+Z',
  redo: 'Shift+Command+Z'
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
  const method = APP_MENU_SELECTION_ACTION_METHODS[action]
  return {
    label,
    ...(isMac ? { accelerator: MAC_ACCELERATORS[action] } : {}),
    click: (_menuItem, _window, event) => {
      const focusedWindow = BrowserWindow.getFocusedWindow()
      if (focusedWindow) {
        // A macOS Cmd+Z the page left unhandled belongs to a plain field; a round trip could undo text typed after it.
        const isUnhandledHistoryKey =
          (action === 'undo' || action === 'redo') && event.triggeredByAccelerator && event.metaKey
        const nativeTarget =
          resolveNativeEditTarget(focusedWindow) ??
          (isUnhandledHistoryKey ? focusedWindow.webContents : null)
        if (nativeTarget) {
          nativeTarget[method]()
          return
        }
        focusedWindow.webContents.send('ui:appMenuSelectionAction', action)
        return
      }
      if (isMac) {
        Menu.sendActionToFirstResponder(`${method}:`)
      }
    }
  }
}

export function createAppMenuHistoryItems(isMac: boolean): Electron.MenuItemConstructorOptions[] {
  // Keep menu hints while non-macOS Ctrl+Z/Ctrl+Y reach focused terminal or DOM controls.
  const hint = (accelerator: string): Electron.MenuItemConstructorOptions =>
    isMac ? {} : { accelerator, registerAccelerator: false }
  return [
    {
      ...createAppMenuSelectionItem({
        action: 'undo',
        label: translateMain('menu.undo', 'Undo'),
        isMac
      }),
      ...hint('Ctrl+Z')
    },
    {
      ...createAppMenuSelectionItem({
        action: 'redo',
        label: translateMain('menu.redo', 'Redo'),
        isMac
      }),
      ...hint(process.platform === 'win32' ? 'Ctrl+Y' : 'Ctrl+Shift+Z')
    }
  ]
}
