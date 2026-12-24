import { BrowserWindow, Menu, webContents } from 'electron'
import { isNativeBrowserPopupWindow } from '../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows'

export type AppMenuSelectionAction = 'copy' | 'select-all' | 'undo' | 'redo'

/** Native pages/popups own Edit actions; null leaves renderer surfaces to Orca. */
export function resolveNativeEditTarget(
  focusedWindow: Electron.BrowserWindow
): Electron.WebContents | null {
  const focusedContents = webContents.getFocusedWebContents() ?? focusedWindow.webContents
  return isNativeBrowserPopupWindow(focusedWindow) || focusedContents !== focusedWindow.webContents
    ? focusedContents
    : null
}

function appMenuSelectionAccelerator(
  action: AppMenuSelectionAction,
  isMac: boolean,
  platform: NodeJS.Platform
): Pick<Electron.MenuItemConstructorOptions, 'accelerator' | 'registerAccelerator'> {
  if (action === 'copy') {
    return isMac ? { accelerator: 'Command+C' } : {}
  }
  if (action === 'select-all') {
    return isMac ? { accelerator: 'Command+A' } : {}
  }
  if (action === 'undo') {
    // Keep menu hints while non-macOS Ctrl+Z/Ctrl+Y reach focused terminal or DOM controls.
    return isMac
      ? { accelerator: 'Command+Z' }
      : { accelerator: 'Ctrl+Z', registerAccelerator: false }
  }
  return isMac
    ? { accelerator: 'Shift+Command+Z' }
    : {
        accelerator: platform === 'win32' ? 'Ctrl+Y' : 'Shift+Ctrl+Z',
        registerAccelerator: false
      }
}

function performNativeTargetAction(
  target: Electron.WebContents,
  action: AppMenuSelectionAction
): void {
  if (action === 'copy') {
    target.copy()
  } else if (action === 'select-all') {
    target.selectAll()
  } else if (action === 'undo') {
    target.undo()
  } else {
    target.redo()
  }
}

const MAC_FIRST_RESPONDER_SELECTORS: Record<AppMenuSelectionAction, string> = {
  copy: 'copy:',
  'select-all': 'selectAll:',
  undo: 'undo:',
  redo: 'redo:'
}

export function createAppMenuUndoRedoItems(
  isMac: boolean,
  labels: { undo: string; redo: string }
): Electron.MenuItemConstructorOptions[] {
  return [
    createAppMenuSelectionItem({ action: 'undo', label: labels.undo, isMac }),
    createAppMenuSelectionItem({ action: 'redo', label: labels.redo, isMac })
  ]
}

export function createAppMenuSelectionItem({
  action,
  label,
  isMac,
  platform = process.platform
}: {
  action: AppMenuSelectionAction
  label: string
  isMac: boolean
  platform?: NodeJS.Platform
}): Electron.MenuItemConstructorOptions {
  return {
    label,
    ...appMenuSelectionAccelerator(action, isMac, platform),
    click: () => {
      const focusedWindow = BrowserWindow.getFocusedWindow()
      if (focusedWindow) {
        const nativeTarget = resolveNativeEditTarget(focusedWindow)
        if (nativeTarget) {
          performNativeTargetAction(nativeTarget, action)
          return
        }
        focusedWindow.webContents.send('ui:appMenuSelectionAction', action)
        return
      }
      if (isMac) {
        Menu.sendActionToFirstResponder(MAC_FIRST_RESPONDER_SELECTORS[action])
      }
    }
  }
}
