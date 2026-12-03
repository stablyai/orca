import { app, type BrowserWindow } from 'electron'
import type { OpenInMainWindowRequest } from '../../../shared/window-ownership/main-window-view-request'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import { mainWindow } from '../app-window-registry'
import { openMainWindowIfAvailable } from './workspace-selection'

const pendingMainViewByWebContentsId = new Map<number, OpenInMainWindowRequest>()

function waitForMainFrameLoaded(window: BrowserWindow): Promise<boolean> {
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return Promise.resolve(false)
  }
  if (!window.webContents.isLoadingMainFrame()) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      window.removeListener('closed', onGone)
      window.webContents.removeListener('destroyed', onGone)
      window.webContents.removeListener('did-finish-load', onLoaded)
      resolve(ready)
    }
    const onGone = (): void => finish(false)
    const onLoaded = (): void => finish(!window.isDestroyed() && !window.webContents.isDestroyed())
    window.once('closed', onGone)
    window.webContents.once('destroyed', onGone)
    window.webContents.once('did-finish-load', onLoaded)
  })
}

/** Open or focus the main window and direct it to an app-wide view (Tasks, Automations, Settings, etc.). */
export async function openAppViewInMainWindow(request: OpenInMainWindowRequest): Promise<boolean> {
  let target = mainWindow()
  let created = false
  if (!target) {
    const opened = await openMainWindowIfAvailable()
    if (!opened) {
      return false
    }
    target = mainWindow()
    created = true
  }
  if (!target || target.isDestroyed() || target.webContents.isDestroyed()) {
    return false
  }
  if (process.platform === 'darwin' && !isBackgroundLaunch()) {
    try {
      app.focus({ steal: true })
    } catch {
      // Best-effort; safelyRevealWindow still brings main forward.
    }
  }
  safelyRevealWindow(target)
  const webContentsId = target.webContents.id
  pendingMainViewByWebContentsId.set(webContentsId, request)
  if (created && !(await waitForMainFrameLoaded(target))) {
    pendingMainViewByWebContentsId.delete(webContentsId)
    return false
  }
  if (target.isDestroyed() || target.webContents.isDestroyed()) {
    pendingMainViewByWebContentsId.delete(webContentsId)
    return false
  }
  target.webContents.send('ui:openMainView', request)
  return true
}

/** Consume any queued main-view open request after a newly created main window attaches its listeners. */
export function consumePendingOpenMainView(webContentsId: number): OpenInMainWindowRequest | null {
  const pending = pendingMainViewByWebContentsId.get(webContentsId) ?? null
  if (pending) {
    pendingMainViewByWebContentsId.delete(webContentsId)
  }
  return pending
}
