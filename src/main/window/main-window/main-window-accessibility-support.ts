import { app, ipcMain, type BrowserWindow } from 'electron'

const IS_ENABLED_CHANNEL = 'window:isAccessibilitySupportEnabled'
const CHANGED_CHANNEL = 'window:accessibility-support-changed'
// On macOS the getter can settle seconds after the last event, whose payload can still be stale.
const SETTLE_DELAYS_MS = [0, 250, 1_000, 2_500, 5_000, 10_000, 20_000, 40_000] as const

type AccessibilityWindow = {
  isDestroyed: BrowserWindow['isDestroyed']
  webContents: Pick<BrowserWindow['webContents'], 'isDestroyed' | 'send'>
}

let disposeActive: (() => void) | undefined

export function installMainWindowAccessibilitySupport({
  mainWindow
}: {
  mainWindow: AccessibilityWindow
}): { dispose: () => void } {
  // A startup retry can replace a window before its closed event arrives.
  disposeActive?.()
  let published: boolean | undefined
  let timers: NodeJS.Timeout[] = []
  const clearTimers = (): void => {
    for (const timer of timers) {
      clearTimeout(timer)
    }
    timers = []
  }
  const read = (): boolean => app.isAccessibilitySupportEnabled?.() ?? false

  const publish = (): void => {
    if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
      clearTimers()
      return
    }
    const enabled = read()
    if (published !== undefined && enabled !== published) {
      mainWindow.webContents.send(CHANGED_CHANNEL, enabled)
      clearTimers()
    }
    published = enabled
  }
  const onChanged = (): void => {
    clearTimers()
    timers = SETTLE_DELAYS_MS.map((delay) => setTimeout(publish, delay).unref())
  }
  ipcMain.handle(IS_ENABLED_CHANNEL, () => {
    const enabled = read()
    // A second caller reading a new value must not suppress delivery to the first.
    published ??= enabled
    return enabled
  })
  app.on('accessibility-support-changed', onChanged)
  const dispose = (): void => {
    if (disposeActive === dispose) {
      clearTimers()
      ipcMain.removeHandler(IS_ENABLED_CHANNEL)
      app.removeListener('accessibility-support-changed', onChanged)
      disposeActive = undefined
    }
  }
  disposeActive = dispose
  return { dispose }
}
