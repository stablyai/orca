import { app, BrowserWindow, systemPreferences } from 'electron'
import {
  KEYBOARD_LAYOUT_CHANGED_CHANNEL,
  type KeyboardLayoutChangeEvent
} from '../../../shared/keybindings/keyboard-layout-events'
import {
  invalidateMacKeyboardLayoutSnapshot,
  setMacKeyboardLayoutSnapshotCaching,
  waitForMacKeyboardLayoutSnapshotIdle
} from '../../keyboard/macos-keyboard-layout-snapshot'
import { readMacKeyboardType } from './macos-keyboard-type'

const INPUT_SOURCE_CHANGED_NOTIFICATION =
  'com.apple.Carbon.TISNotifySelectedKeyboardInputSourceChanged'

export function registerMacKeyboardLayoutChangeNotifications(): () => void {
  if (process.platform !== 'darwin') {
    return () => undefined
  }

  let disposed = false
  let subscriptionId: number
  let generation = 0
  const broadcast = (event: KeyboardLayoutChangeEvent): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(KEYBOARD_LAYOUT_CHANGED_CHANNEL, event)
        }
      } catch {
        // The window can close between the liveness check and send.
      }
    }
  }
  // Input-source notifications are system-wide. Leave renderers invalidated until Orca needs the layout.
  let pendingRefresh: number | null = null
  const refreshOnFocus = (): void => {
    if (pendingRefresh === null || disposed) {
      return
    }
    const current = pendingRefresh
    pendingRefresh = null
    broadcast({ phase: 'refresh', generation: current })
  }
  const refreshAfterCurrentRead = async (nextGeneration: number): Promise<void> => {
    await waitForMacKeyboardLayoutSnapshotIdle()
    if (!disposed && nextGeneration === generation) {
      pendingRefresh = nextGeneration
      if (BrowserWindow.getFocusedWindow()) {
        refreshOnFocus()
      }
    }
  }

  try {
    subscriptionId = systemPreferences.subscribeNotification(
      INPUT_SOURCE_CHANGED_NOTIFICATION,
      () => {
        if (disposed) {
          return
        }
        pendingRefresh = null
        invalidateMacKeyboardLayoutSnapshot()
        const nextGeneration = ++generation
        broadcast({ phase: 'invalidated', generation: nextGeneration })
        void refreshAfterCurrentRead(nextGeneration)
      }
    )
    setMacKeyboardLayoutSnapshotCaching(readMacKeyboardType)
  } catch {
    return () => undefined
  }

  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    app.removeListener('browser-window-focus', refreshOnFocus)
    app.removeListener('will-quit', dispose)
    try {
      systemPreferences.unsubscribeNotification(subscriptionId)
    } catch {
      // Native notification teardown is best-effort during process exit.
    }
    setMacKeyboardLayoutSnapshotCaching(null)
  }
  app.on('browser-window-focus', refreshOnFocus)
  app.once('will-quit', dispose)
  return dispose
}
