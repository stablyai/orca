import type { BrowserWindow } from 'electron'
import { forgetBrowserPageGuestsGone } from '../extensions/tabs-and-windows/browser-extension-unloaded-pages'

/** Sent by the renderer's browser request bridge once its workspaces are restored. */
const TAB_REQUESTS_READY_CHANNEL = 'browser:tabRequestsReady'

type WatchedEntry = {
  readonly window: BrowserWindow
  ready: boolean
  readonly waiters: Set<(ready: boolean) => void>
  cleanup: () => void
}

const watchedById = new Map<number, WatchedEntry>()
let watchedWindow: BrowserWindow | null = null
let readyWindow: BrowserWindow | null = null
const waiters = new Set<(window: BrowserWindow | null) => void>()
const reloadListeners = new Set<() => void>()

/** Calls back whenever a window drops its document, and with it every page it was still opening. */
export function onBrowserWindowReload(listener: () => void): () => void {
  reloadListeners.add(listener)
  return () => void reloadListeners.delete(listener)
}

/** Tracks when a full window's renderer accepts browser tab requests (reset on navigation/crash). */
export function watchBrowserWindowReadiness(
  window: BrowserWindow,
  options?: { isMain?: boolean }
): void {
  if (window.isDestroyed?.() || !window.webContents?.ipc?.on) {
    return
  }
  const isMain = options?.isMain === true
  const windowId = typeof window.id === 'number' ? window.id : null
  const entry: WatchedEntry = { window, ready: false, waiters: new Set(), cleanup: () => {} }
  if (windowId !== null) {
    watchedById.get(windowId)?.cleanup()
    watchedById.set(windowId, entry)
  }
  if (isMain) {
    watchedWindow = window
    readyWindow = null
  }
  const contents = window.webContents
  const onReady = (): void => {
    if ((windowId !== null && watchedById.get(windowId) !== entry) || window.isDestroyed?.()) {
      return
    }
    entry.ready = true
    entry.waiters.forEach((resolve) => resolve(true))
    if (isMain && watchedWindow === window) {
      readyWindow = window
      // Why: the guests a reload destroyed were not closes; their pages are restored, unloaded.
      forgetBrowserPageGuestsGone()
      waiters.forEach((resolve) => resolve(window))
    }
  }
  const reset = (): void => {
    entry.ready = false
    if (isMain && readyWindow === window) {
      readyWindow = null
    }
  }
  const onNavigate = (): void => {
    reset()
    reloadListeners.forEach((listener) => listener())
  }
  const onCrash = (): void => {
    reset()
    if (!isMain) {
      entry.waiters.forEach((resolve) => resolve(false))
    }
  }
  let cleaned = false
  const cleanup = (): void => {
    if (cleaned) {
      return
    }
    cleaned = true
    reset()
    if (windowId !== null && watchedById.get(windowId) === entry) {
      watchedById.delete(windowId)
    }
    entry.waiters.forEach((resolve) => resolve(false))
    if (!window.isDestroyed?.()) {
      window.off?.('closed', cleanup)
    }
    if (!contents.isDestroyed?.()) {
      contents.off?.('did-navigate', onNavigate)
      contents.off?.('render-process-gone', onCrash)
      contents.off?.('destroyed', cleanup)
      contents.ipc.removeListener?.(TAB_REQUESTS_READY_CHANNEL, onReady)
    }
  }
  entry.cleanup = cleanup
  contents.ipc.on(TAB_REQUESTS_READY_CHANNEL, onReady)
  contents.on('did-navigate', onNavigate)
  contents.on('render-process-gone', onCrash)
  window.once?.('closed', cleanup)
  contents.once?.('destroyed', cleanup)
}

/** Follows whether Orca's main window can take browser tab requests (reset on reload/crash). */
export function watchBrowserMainWindowReadiness(window: BrowserWindow): void {
  watchBrowserWindowReadiness(window, { isMain: true })
}

/** True when `windowId` is already accepting browser tab requests. */
export function isBrowserWindowReady(windowId: number): boolean {
  const entry = watchedById.get(windowId)
  return Boolean(entry?.ready && !entry.window.isDestroyed?.())
}

/** True once `windowId` accepts tab requests (or if unwatched); false if closed or timed out. */
export function whenBrowserWindowReady(windowId: number, timeoutMs: number): Promise<boolean> {
  const entry = watchedById.get(windowId)
  if (!entry || entry.ready || entry.window.isDestroyed?.()) {
    return Promise.resolve(!entry || (entry.ready && !entry.window.isDestroyed?.()))
  }
  return new Promise((resolve) => {
    const done = (ready: boolean): void => {
      clearTimeout(timer)
      entry.waiters.delete(done)
      resolve(ready)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    entry.waiters.add(done)
  })
}

/** The main window once its renderer takes tab requests; null if that takes over `timeoutMs`. */
export function whenBrowserMainWindowReady(timeoutMs: number): Promise<BrowserWindow | null> {
  if (readyWindow && !readyWindow.isDestroyed()) {
    return Promise.resolve(readyWindow)
  }
  return new Promise((resolve) => {
    const done = (window: BrowserWindow | null): void => {
      clearTimeout(timer)
      waiters.delete(done)
      resolve(window)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    waiters.add(done)
  })
}
