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
  if (windowId !== null) {
    watchedById.get(windowId)?.cleanup()
  }
  const entry: WatchedEntry = { window, ready: false, waiters: new Set(), cleanup: () => {} }
  if (windowId !== null) {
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
    for (const resolve of entry.waiters) {
      resolve(true)
    }
    if (isMain && watchedWindow === window) {
      readyWindow = window
      // Why: the guests a reload destroyed were not closes; their pages are restored, unloaded.
      forgetBrowserPageGuestsGone()
      for (const resolve of waiters) {
        resolve(window)
      }
    }
  }
  const reset = (): void => {
    entry.ready = false
    if (isMain && readyWindow === window) {
      readyWindow = null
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
    for (const resolve of entry.waiters) {
      resolve(false)
    }
    if (!window.isDestroyed?.()) {
      window.off?.('closed', cleanup)
    }
    if (!contents.isDestroyed?.()) {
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

/**
 * Follows whether Orca's main window can take browser tab requests. Extensions open tabs from
 * the moment they load, and agent commands wake hidden tabs right after a reload, before the
 * renderer listens or has restored its tabs; a request sent then is dropped and times out. Each
 * renderer document says it is ready once, so a reload resets this.
 */
export function watchBrowserMainWindowReadiness(window: BrowserWindow): void {
  watchBrowserWindowReadiness(window, { isMain: true })
}

/** True when `windowId` is already accepting browser tab requests. */
export function isBrowserWindowReady(windowId: number): boolean {
  const entry = watchedById.get(windowId)
  return Boolean(entry?.ready && !entry.window.isDestroyed?.())
}

/** True once `windowId` accepts tab requests; false immediately if unwatched/closed or after `timeoutMs`. */
export function whenBrowserWindowReady(windowId: number, timeoutMs: number): Promise<boolean> {
  const entry = watchedById.get(windowId)
  if (!entry || entry.window.isDestroyed?.()) {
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
