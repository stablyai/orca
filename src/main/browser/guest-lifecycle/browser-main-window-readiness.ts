import type { BrowserWindow } from 'electron'
import { forgetBrowserPageGuestsGone } from '../extensions/tabs-and-windows/browser-extension-unloaded-pages'

const TAB_REQUESTS_READY_CHANNEL = 'browser:tabRequestsReady'

type WatchedWindowEntry = {
  readonly window: BrowserWindow
  ready: boolean
  readonly waiters: Set<(ready: boolean) => void>
  cleanup: () => void
}

const watchedById = new Map<number, WatchedWindowEntry>()
let watchedMainWindow: BrowserWindow | null = null
let readyMainWindow: BrowserWindow | null = null
const mainWaiters = new Set<(window: BrowserWindow | null) => void>()

function settle(waiters: Set<(ready: boolean) => void>, ready: boolean): void {
  for (const resolve of waiters) {
    resolve(ready)
  }
}

/** Tracks when a full window's renderer accepts browser tab requests (reset on navigation/crash). */
export function watchBrowserWindowReadiness(
  window: BrowserWindow,
  options?: { isMain?: boolean }
): void {
  if (window.isDestroyed()) {
    return
  }
  const isMain = options?.isMain === true
  const windowId = window.id
  watchedById.get(windowId)?.cleanup()
  const entry: WatchedWindowEntry = {
    window,
    ready: false,
    waiters: new Set(),
    cleanup: () => {}
  }
  watchedById.set(windowId, entry)
  if (isMain) {
    watchedMainWindow = window
    readyMainWindow = null
  }
  const contents = window.webContents
  const onReady = (): void => {
    if (watchedById.get(windowId) !== entry || window.isDestroyed()) {
      return
    }
    entry.ready = true
    settle(entry.waiters, true)
    if (isMain && watchedMainWindow === window) {
      readyMainWindow = window
      // Why: the guests a reload destroyed were not closes; their pages are restored, unloaded.
      forgetBrowserPageGuestsGone()
      for (const resolve of mainWaiters) {
        resolve(window)
      }
    }
  }
  const reset = (): void => {
    entry.ready = false
    if (isMain && readyMainWindow === window) {
      readyMainWindow = null
    }
  }
  let cleaned = false
  const cleanup = (): void => {
    if (cleaned) {
      return
    }
    cleaned = true
    reset()
    if (watchedById.get(windowId) === entry) {
      watchedById.delete(windowId)
    }
    settle(entry.waiters, false)
    if (!window.isDestroyed()) {
      window.off?.('closed', cleanup)
    }
    if (!contents.isDestroyed()) {
      contents.off?.('did-navigate', reset)
      contents.off?.('render-process-gone', reset)
      contents.off?.('destroyed', cleanup)
      contents.ipc.removeListener?.(TAB_REQUESTS_READY_CHANNEL, onReady)
    }
  }
  entry.cleanup = cleanup
  contents.ipc.on(TAB_REQUESTS_READY_CHANNEL, onReady)
  contents.on('did-navigate', reset)
  contents.on('render-process-gone', reset)
  window.once?.('closed', cleanup)
  contents.once?.('destroyed', cleanup)
}

export function watchBrowserMainWindowReadiness(window: BrowserWindow): void {
  watchBrowserWindowReadiness(window, { isMain: true })
}

/** True once `windowId` accepts tab requests; false immediately if unwatched/closed or after `timeoutMs`. */
export function whenBrowserWindowReady(windowId: number, timeoutMs: number): Promise<boolean> {
  const entry = watchedById.get(windowId)
  if (!entry || entry.window.isDestroyed()) {
    return Promise.resolve(false)
  }
  if (entry.ready) {
    return Promise.resolve(true)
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
  if (readyMainWindow && !readyMainWindow.isDestroyed()) {
    return Promise.resolve(readyMainWindow)
  }
  return new Promise((resolve) => {
    const done = (window: BrowserWindow | null): void => {
      clearTimeout(timer)
      mainWaiters.delete(done)
      resolve(window)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    mainWaiters.add(done)
  })
}
