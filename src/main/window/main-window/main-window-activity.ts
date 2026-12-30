import { BrowserWindow, ipcMain } from 'electron'
import {
  isOrcadSidecarLaunch,
  isWindowlessLaunch
} from '../activation/foreground-activation-policy'

const ACTIVE_CHANGED_CHANNEL = 'window:active-changed'
const IS_ACTIVE_CHANNEL = 'window:isActive'
const SHOWN_CHANGED_CHANNEL = 'window:shown-changed'
const IS_SHOWN_CHANNEL = 'window:isShown'

type ActivityEvent = 'focus' | 'blur' | 'minimize' | 'restore' | 'hide' | 'show' | 'closed'

/** The parts of a BrowserWindow the relay uses. */
export type ActivityWindow = {
  isDestroyed: () => boolean
  isFocused: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
  // Method syntax: BrowserWindow declares one overload per event, which only this form accepts.
  on(event: ActivityEvent, listener: () => void): unknown
  once?: (event: 'closed', listener: () => void) => unknown
  webContents: { isDestroyed: () => boolean; send: (channel: string, value: boolean) => void }
}

// Windows can report isVisible() === true before a background-launched window is ever shown.
const windowEverShown = new WeakMap<ActivityWindow, boolean>()

function hasWindowBeenShown(window: ActivityWindow): boolean {
  return windowEverShown.get(window) !== false
}

/** Focused, shown and not minimized: the window the user is looking at and working in. */
function isWindowActive(window: ActivityWindow): boolean {
  return (
    !window.isDestroyed() &&
    hasWindowBeenShown(window) &&
    window.isFocused() &&
    window.isVisible() &&
    !window.isMinimized()
  )
}

function isWindowShown(window: ActivityWindow): boolean {
  if (window.isDestroyed() || window.isMinimized()) {
    return false
  }
  // Windowless automation drives a live renderer off screen until the first native show.
  return hasWindowBeenShown(window)
    ? window.isVisible()
    : isWindowlessLaunch() && !isOrcadSidecarLaunch()
}

function resolveSenderWindow(
  event: Electron.IpcMainInvokeEvent | undefined,
  fallback: ActivityWindow | null
): ActivityWindow | null {
  if (event?.sender && typeof BrowserWindow?.fromWebContents === 'function') {
    const owned = BrowserWindow.fromWebContents(event.sender)
    if (owned) {
      return owned
    }
  }
  return fallback
}

// A hidden window only needs the newest download percentage when shown again.
const pendingProgress = new WeakMap<ActivityWindow, () => void>()

export function deferWindowProgress(window: ActivityWindow, send: (() => void) | null): boolean {
  if (send && !isWindowShown(window)) {
    pendingProgress.set(window, send)
    return true
  }
  pendingProgress.delete(window)
  return false
}

const liveActivityWindows = new Set<ActivityWindow>()
let fallbackActivityWindow: ActivityWindow | null = null
let ipcHandlersInstalled = false

function maybeRemoveIpcHandlers(): void {
  if (liveActivityWindows.size > 0 || !ipcHandlersInstalled) {
    return
  }
  ipcHandlersInstalled = false
  fallbackActivityWindow = null
  if (typeof ipcMain?.removeHandler === 'function') {
    ipcMain.removeHandler(IS_ACTIVE_CHANNEL)
    ipcMain.removeHandler(IS_SHOWN_CHANNEL)
  }
}

function ensureWindowActivityIpcHandlers(window: ActivityWindow): void {
  fallbackActivityWindow ??= window
  if (ipcHandlersInstalled || typeof ipcMain?.handle !== 'function') {
    return
  }
  ipcHandlersInstalled = true
  ipcMain.handle(IS_ACTIVE_CHANNEL, (event) => {
    const target = resolveSenderWindow(event, fallbackActivityWindow)
    return target ? isWindowActive(target) : false
  })
  ipcMain.handle(IS_SHOWN_CHANNEL, (event) => {
    const target = resolveSenderWindow(event, fallbackActivityWindow)
    return target ? isWindowShown(target) : false
  })
}

/** Relays native active and shown/minimized transitions to one BrowserWindow's own renderer. */
export function attachWindowActivityRelay(window: ActivityWindow, initiallyShown: boolean): void {
  if (liveActivityWindows.has(window)) {
    return
  }
  liveActivityWindows.add(window)
  windowEverShown.set(window, initiallyShown)
  ensureWindowActivityIpcHandlers(window)
  let lastActive: boolean | null = null
  let lastShown: boolean | null = null
  const relay = (): void => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      return
    }
    const active = isWindowActive(window)
    if (active !== lastActive) {
      lastActive = active
      window.webContents.send(ACTIVE_CHANGED_CHANNEL, active)
    }
    const shown = isWindowShown(window)
    if (shown !== lastShown) {
      lastShown = shown
      window.webContents.send(SHOWN_CHANGED_CHANNEL, shown)
      if (shown) {
        pendingProgress.get(window)?.()
        pendingProgress.delete(window)
      }
    }
  }
  const markShownAndRelay = (): void => {
    windowEverShown.set(window, true)
    relay()
  }
  const onClosed = (): void => {
    liveActivityWindows.delete(window)
    if (fallbackActivityWindow === window) {
      fallbackActivityWindow = liveActivityWindows.values().next().value ?? null
    }
    maybeRemoveIpcHandlers()
  }
  window.on('focus', markShownAndRelay)
  window.on('blur', relay)
  window.on('minimize', relay)
  window.on('restore', markShownAndRelay)
  window.on('hide', relay)
  window.on('show', markShownAndRelay)
  if (typeof window.once === 'function') {
    window.once('closed', onClosed)
  } else {
    window.on('closed', onClosed)
  }
}

/** Tells the renderer when its owning window becomes active or shown/minimized. Why from main: the
 *  renderer's `visibilityState` can stay 'visible' while minimized or stay 'hidden' after macOS sleep. */
export function installMainWindowActivityRelay(
  window: ActivityWindow,
  initiallyShown: boolean
): { dispose: () => void } {
  attachWindowActivityRelay(window, initiallyShown)
  return {
    dispose: () => {
      liveActivityWindows.delete(window)
      if (fallbackActivityWindow === window) {
        fallbackActivityWindow = liveActivityWindows.values().next().value ?? null
      }
      // Keep global IPC handlers alive while secondary full windows survive the primary window closing.
      maybeRemoveIpcHandlers()
    }
  }
}
