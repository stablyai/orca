import type { CrashReportDetailValue } from '../../shared/crash-reporting/crash-reporting'

export type FocusedTargetElectronApi = {
  app: {
    on(event: string, listener: () => void): unknown
    off(event: string, listener: () => void): unknown
  }
  BrowserWindow: {
    getFocusedWindow(): {
      id: number
      isDestroyed(): boolean
      isVisible(): boolean
      isMinimized(): boolean
    } | null
  }
  webContents: {
    getFocusedWebContents(): {
      id: number
      isDestroyed(): boolean
      getType(): string
      hostWebContents?: { id: number; isDestroyed(): boolean } | null
    } | null
  }
}

let electronApi: FocusedTargetElectronApi | null = null
let lastWindowFocusAt: number | null = null
let lastWindowBlurAt: number | null = null
let appActive: boolean | null = null
let lastAppActiveChangeAt: number | null = null

/** Track window focus/blur and macOS app activation timestamps in memory with zero I/O. */
export function installFocusedTargetObserver(
  api: FocusedTargetElectronApi,
  now: () => number = Date.now
): () => void {
  electronApi = api
  const onFocus = (): void => {
    lastWindowFocusAt = now()
    if (process.platform === 'darwin' && appActive === null) {
      appActive = true
    }
  }
  const onBlur = (): void => {
    lastWindowBlurAt = now()
  }
  const onBecomeActive = (): void => {
    appActive = true
    lastAppActiveChangeAt = now()
  }
  const onResignActive = (): void => {
    appActive = false
    lastAppActiveChangeAt = now()
  }

  api.app.on('browser-window-focus', onFocus)
  api.app.on('browser-window-blur', onBlur)
  if (process.platform === 'darwin') {
    api.app.on('did-become-active', onBecomeActive)
    api.app.on('did-resign-active', onResignActive)
  }

  return () => {
    if (electronApi === api) {
      electronApi = null
    }
    api.app.off('browser-window-focus', onFocus)
    api.app.off('browser-window-blur', onBlur)
    if (process.platform === 'darwin') {
      api.app.off('did-become-active', onBecomeActive)
      api.app.off('did-resign-active', onResignActive)
    }
  }
}

/** Synchronous, title/URL-free snapshot of which window and webContents currently hold focus. */
export function describeFocusedTarget(
  now: () => number = Date.now
): Record<string, CrashReportDetailValue> {
  if (!electronApi) {
    return {}
  }
  const result: Record<string, CrashReportDetailValue> = {}
  const currentTime = now()

  try {
    const focusedWindow = electronApi.BrowserWindow.getFocusedWindow() ?? null
    if (focusedWindow && !focusedWindow.isDestroyed()) {
      result.focusedWindowId = focusedWindow.id
      result.focusedWindowVisible = focusedWindow.isVisible()
      result.focusedWindowMinimized = focusedWindow.isMinimized()
    } else {
      result.focusedWindowId = null
    }
  } catch {
    // Disposed handles must never break diagnostic emission.
  }

  try {
    const focusedWebContents = electronApi.webContents.getFocusedWebContents() ?? null
    if (focusedWebContents && !focusedWebContents.isDestroyed()) {
      result.focusedWebContentsId = focusedWebContents.id
      result.focusedWebContentsType = focusedWebContents.getType()
      const host = focusedWebContents.hostWebContents
      if (host && !host.isDestroyed()) {
        result.focusedHostWebContentsId = host.id
      }
    } else {
      result.focusedWebContentsId = null
    }
  } catch {
    // Disposed handles must never break diagnostic emission.
  }

  if (lastWindowFocusAt !== null) {
    result.msSinceLastWindowFocus = Math.max(0, Math.round(currentTime - lastWindowFocusAt))
  }
  if (lastWindowBlurAt !== null) {
    result.msSinceLastWindowBlur = Math.max(0, Math.round(currentTime - lastWindowBlurAt))
  }
  if (appActive !== null) {
    result.appActive = appActive
  }
  if (lastAppActiveChangeAt !== null) {
    result.msSinceAppActiveChange = Math.max(0, Math.round(currentTime - lastAppActiveChangeAt))
  }

  return result
}

export function resetFocusedTargetObserverStateForTests(): void {
  electronApi = null
  lastWindowFocusAt = null
  lastWindowBlurAt = null
  appActive = null
  lastAppActiveChangeAt = null
}
