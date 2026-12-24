import { BrowserWindow, Menu } from 'electron'
import { resolveNativeEditTarget } from './app-menu-selection-item'

export type AppMenuHistoryAction = 'undo' | 'redo'

type HistoryWindow = {
  webContents: {
    send: (channel: 'ui:appMenuSelectionAction', action: AppMenuHistoryAction) => void
  }
}

type NativeHistoryTarget = {
  undo: () => void
  redo: () => void
}

/** Native pages own undo; otherwise the renderer applies the editor's own history. */
export function dispatchAppMenuHistoryAction({
  action,
  isMac,
  focusedWindow,
  nativeTarget,
  sendToFirstResponder
}: {
  action: AppMenuHistoryAction
  isMac: boolean
  focusedWindow: HistoryWindow | null
  nativeTarget: NativeHistoryTarget | null
  sendToFirstResponder: (selector: 'undo:' | 'redo:') => void
}): void {
  if (focusedWindow) {
    if (nativeTarget) {
      if (action === 'undo') {
        nativeTarget.undo()
      } else {
        nativeTarget.redo()
      }
      return
    }
    focusedWindow.webContents.send('ui:appMenuSelectionAction', action)
    return
  }
  if (isMac) {
    sendToFirstResponder(action === 'undo' ? 'undo:' : 'redo:')
  }
}

export function activateAppMenuHistoryItem(action: AppMenuHistoryAction, isMac: boolean): void {
  const focusedWindow = BrowserWindow.getFocusedWindow()
  dispatchAppMenuHistoryAction({
    action,
    isMac,
    focusedWindow,
    nativeTarget: focusedWindow ? resolveNativeEditTarget(focusedWindow) : null,
    sendToFirstResponder: (selector) => Menu.sendActionToFirstResponder(selector)
  })
}

export function createAppMenuHistoryItem(
  action: AppMenuHistoryAction,
  label: string,
  isMac: boolean
): Electron.MenuItemConstructorOptions {
  // Roles undo the DOM field, which is empty here; non-macOS shortcuts stay unregistered so Ctrl+Z/Ctrl+Y still reach the page.
  return {
    label,
    accelerator: action === 'undo' ? 'CmdOrCtrl+Z' : isMac ? 'Shift+CmdOrCtrl+Z' : 'CmdOrCtrl+Y',
    ...(isMac ? {} : { registerAccelerator: false }),
    click: () => activateAppMenuHistoryItem(action, isMac)
  }
}
