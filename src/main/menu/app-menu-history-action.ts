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
  // Role undo/redo edits the DOM field. Monaco and the rich Markdown editor keep their own history, so the role has nothing to undo.
  // Non-macOS accelerators stay unregistered so Ctrl+Z/Ctrl+Y still reach a focused terminal or text control.
  return {
    label,
    accelerator: action === 'undo' ? 'CmdOrCtrl+Z' : isMac ? 'Shift+CmdOrCtrl+Z' : 'CmdOrCtrl+Y',
    ...(isMac ? {} : { registerAccelerator: false }),
    click: () => activateAppMenuHistoryItem(action, isMac)
  }
}
