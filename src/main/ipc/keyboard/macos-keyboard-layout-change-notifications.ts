import { app, BrowserWindow, systemPreferences } from 'electron'
import {
  KEYBOARD_LAYOUT_CHANGED_CHANNEL,
  type KeyboardLayoutChangeEvent
} from '../../../shared/keybindings/keyboard-layout-events'
import {
  invalidateMacKeyboardLayoutSnapshot,
  setMacKeyboardLayoutSnapshotCaching,
  waitForMacKeyboardLayoutSnapshotIdle
} from './macos-keyboard-layout-snapshot'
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
  let pendingGeneration: number | null = null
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
  const refreshAfterCurrentRead = async (nextGeneration: number): Promise<void> => {
    await waitForMacKeyboardLayoutSnapshotIdle()
    if (disposed || nextGeneration !== generation) {
      return
    }
    if (app.isActive()) {
      broadcast({ phase: 'refresh', generation: nextGeneration })
    } else {
      pendingGeneration = nextGeneration
    }
  }
  // Renderers ignore their own focus refresh until this event unblocks them.
  const refreshOnActivation = (): void => {
    if (pendingGeneration !== generation) {
      return
    }
    pendingGeneration = null
    broadcast({ phase: 'refresh', generation })
  }

  try {
    subscriptionId = systemPreferences.subscribeNotification(
      INPUT_SOURCE_CHANGED_NOTIFICATION,
      () => {
        if (disposed) {
          return
        }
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
    app.removeListener('will-quit', dispose)
    app.removeListener('did-become-active', refreshOnActivation)
    try {
      systemPreferences.unsubscribeNotification(subscriptionId)
    } catch {
      // Native notification teardown is best-effort during process exit.
    }
    setMacKeyboardLayoutSnapshotCaching(null)
  }
  app.on('did-become-active', refreshOnActivation)
  app.once('will-quit', dispose)
  return dispose
}
