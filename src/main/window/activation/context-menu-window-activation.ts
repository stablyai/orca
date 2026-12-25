import { app, type BrowserWindow } from 'electron'
import { safelyFocusApp } from './focus-existing-window'
import { isBackgroundLaunch } from './foreground-activation-policy'

// macOS skips activation on a right press, and an unfocused window emits no focus events, so menus highlight nothing.
export function installContextMenuWindowActivation(window: BrowserWindow): void {
  if (process.platform !== 'darwin' || isBackgroundLaunch()) {
    return
  }
  window.webContents.on('input-event', (_event, input) => {
    const isRightPress = input.type === 'mouseDown' && 'button' in input && input.button === 'right'
    if (!isRightPress || window.isDestroyed() || window.isFocused()) {
      return
    }
    safelyFocusApp(app)
    window.focus()
  })
}
