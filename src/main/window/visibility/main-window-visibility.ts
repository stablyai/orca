import type { BrowserWindow } from 'electron'

// macOS recreates windows after Dock activation; process-global subscribers survive and each new window relays show/restore here.
type MainWindowBecameVisibleListener = () => void

type MainWindowVisibilityState = {
  isDestroyed: () => boolean
  isVisible?: () => boolean
  isMinimized?: () => boolean
}

function createMainWindowSignal(): {
  notify: () => void
  subscribe: (listener: MainWindowBecameVisibleListener) => () => void
} {
  const listeners = new Set<MainWindowBecameVisibleListener>()
  return {
    notify: () => {
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

const becameVisible = createMainWindowSignal()
const focused = createMainWindowSignal()
const hidden = createMainWindowSignal()

// Windows can report a never-shown window as visible; only a real show or restore proves one was.
let mainWindowShown = false
const trackedWindowShownState = new WeakMap<object, boolean>()
export function notifyMainWindowBecameVisible(): void {
  mainWindowShown = true
  becameVisible.notify()
}
/**
 * Tracks whether `window` was ever shown: a show, restore or focus. Attach right after creation,
 * before any await, so no show is missed; never read isVisible(), which Windows can report true
 * for a background-launched window that was never shown.
 */
export function trackMainWindowShown(window: Pick<BrowserWindow, 'on'>): void {
  trackedWindowShownState.set(window, false)
  const markShown = (): void => {
    mainWindowShown = true
    trackedWindowShownState.set(window, true)
  }
  const markHidden = (): void => {
    trackedWindowShownState.set(window, false)
  }
  window.on('show', markShown)
  window.on('restore', markShown)
  window.on('focus', markShown)
  window.on('hide', markHidden)
  window.on('minimize', markHidden)
}
/** Whether a main window was ever actually shown (shown, restored or focused), not only created. */
export function hasMainWindowBeenShown(): boolean {
  return mainWindowShown
}
/** True only when `window` is alive, not minimized, visible, and (if tracked) has been shown. */
export function isWindowShownAndVisible(window: BrowserWindow | null): window is BrowserWindow {
  if (window === null || window.isDestroyed()) {
    return false
  }
  if (trackedWindowShownState.get(window) === false) {
    return false
  }
  return window.isVisible() && !window.isMinimized()
}
export const onMainWindowBecameVisible = becameVisible.subscribe
export const notifyMainWindowFocused = focused.notify
export const onMainWindowFocused = focused.subscribe
export const notifyMainWindowHidden = hidden.notify
export const onMainWindowHidden = hidden.subscribe

export function isMainWindowVisible(window: MainWindowVisibilityState | null): boolean {
  if (window === null || window.isDestroyed()) {
    return false
  }

  // Minimal older window doubles lack visibility APIs; default them to visible.
  const isVisible = window.isVisible?.() ?? true
  const isMinimized = window.isMinimized?.() ?? false
  return isVisible && !isMinimized
}
