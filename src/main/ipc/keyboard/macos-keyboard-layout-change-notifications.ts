import { isDeepStrictEqual } from 'node:util'
import {
  app,
  BrowserWindow,
  ipcMain,
  systemPreferences,
  type IpcMainEvent,
  type WebContents
} from 'electron'
import {
  KEYBOARD_LAYOUT_CHANGED_CHANNEL,
  MAC_SHORTCUT_LAYOUT_CHANNEL,
  type KeyboardLayoutChangeEvent
} from '../../../shared/keybindings/keyboard-layout-events'
import {
  getMacShortcutLayout,
  setMacShortcutLayout,
  type MacShortcutLayout
} from '../../../shared/keybindings/mac-shortcut-layout'
import {
  readMacKeyboardLayoutSnapshotResult,
  waitForMacKeyboardLayoutSnapshotIdle
} from './macos-keyboard-layout-snapshot'

const INPUT_SOURCE_CHANGED_NOTIFICATION =
  'com.apple.Carbon.TISNotifySelectedKeyboardInputSourceChanged'
const LAYOUT_RETRY_DELAYS_MS = [200, 500, 1000]

function sendToRenderer(contents: WebContents, channel: string, payload: unknown): void {
  try {
    if (!contents.isDestroyed()) {
      contents.send(channel, payload)
    }
  } catch {
    // The renderer can close between the liveness check and send.
  }
}

export function registerMacKeyboardLayoutChangeNotifications(): () => void {
  if (process.platform !== 'darwin') {
    return () => undefined
  }

  let disposed = false
  let subscriptionId: number | undefined
  let generation = 0
  let waitingForPreviousRead = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  setMacShortcutLayout(null)
  const shortcutSubscribers = new Set<WebContents>()
  const clearScheduledRetry = (resetAttempts = false): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (resetAttempts) {
      retryAttempt = 0
    }
  }
  const scheduleRetry = (targetGeneration: number): void => {
    if (retryTimer !== null || retryAttempt >= LAYOUT_RETRY_DELAYS_MS.length) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!disposed && targetGeneration === generation) {
        void refreshShortcutLayout()
      }
    }, LAYOUT_RETRY_DELAYS_MS[retryAttempt++])
    retryTimer.unref?.()
  }
  const broadcast = (event: KeyboardLayoutChangeEvent): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        sendToRenderer(window.webContents, KEYBOARD_LAYOUT_CHANGED_CHANNEL, event)
      }
    }
  }
  const publishShortcutLayout = (layout: MacShortcutLayout): void => {
    if (!isDeepStrictEqual(layout, getMacShortcutLayout())) {
      setMacShortcutLayout(layout)
      for (const contents of shortcutSubscribers) {
        sendToRenderer(contents, MAC_SHORTCUT_LAYOUT_CHANNEL, layout)
      }
    }
  }
  const refreshShortcutLayout = async (): Promise<void> => {
    if (waitingForPreviousRead) {
      return
    }
    const requestedGeneration = generation
    const result = await readMacKeyboardLayoutSnapshotResult()
    if (!disposed && requestedGeneration === generation) {
      if (result.status === 'failed') {
        // Keep the last verified layout while OS change notifications remain responsible for invalidation.
        if (subscriptionId === undefined) {
          publishShortcutLayout(null)
        }
        if (getMacShortcutLayout() === null) {
          scheduleRetry(requestedGeneration)
        }
        return
      }
      clearScheduledRetry(true)
      if (
        result.status === 'helper-missing' ||
        Object.keys(result.snapshot.keyCharacters).length === 0
      ) {
        publishShortcutLayout(undefined)
        return
      }
      publishShortcutLayout(result.snapshot.keyCharacters)
    }
  }
  const sendCurrentShortcutLayout = (event: IpcMainEvent, request?: 'refresh'): void => {
    const contents = event.sender
    if (
      contents.isDestroyed() ||
      event.senderFrame === null ||
      event.senderFrame !== contents.mainFrame
    ) {
      return
    }
    if (!shortcutSubscribers.has(contents)) {
      shortcutSubscribers.add(contents)
      contents.once('destroyed', () => shortcutSubscribers.delete(contents))
    }
    // The initial reply and subsequent changes arrive in order on the same channel.
    sendToRenderer(contents, MAC_SHORTCUT_LAYOUT_CHANNEL, getMacShortcutLayout())
    if (request === 'refresh') {
      clearScheduledRetry(true)
      void refreshShortcutLayout()
    }
  }
  const refreshAfterCurrentRead = async (nextGeneration: number): Promise<void> => {
    await waitForMacKeyboardLayoutSnapshotIdle()
    if (!disposed && nextGeneration === generation) {
      waitingForPreviousRead = false
      void refreshShortcutLayout()
      broadcast({ phase: 'refresh', generation: nextGeneration })
    }
  }

  try {
    subscriptionId = systemPreferences.subscribeNotification(
      INPUT_SOURCE_CHANGED_NOTIFICATION,
      () => {
        if (disposed) {
          return
        }
        const nextGeneration = ++generation
        waitingForPreviousRead = true
        clearScheduledRetry(true)
        publishShortcutLayout(null)
        broadcast({ phase: 'invalidated', generation: nextGeneration })
        void refreshAfterCurrentRead(nextGeneration)
      }
    )
  } catch {
    // Window focus also refreshes the layout when native notifications are unavailable.
  }
  ipcMain.on(MAC_SHORTCUT_LAYOUT_CHANNEL, sendCurrentShortcutLayout)
  app.on('browser-window-focus', refreshShortcutLayout)
  void refreshShortcutLayout()

  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    clearScheduledRetry(true)
    app.removeListener('will-quit', dispose)
    app.removeListener('browser-window-focus', refreshShortcutLayout)
    ipcMain.removeListener(MAC_SHORTCUT_LAYOUT_CHANNEL, sendCurrentShortcutLayout)
    shortcutSubscribers.clear()
    if (subscriptionId !== undefined) {
      try {
        systemPreferences.unsubscribeNotification(subscriptionId)
      } catch {
        // Native notification teardown is best-effort during process exit.
      }
    }
  }
  app.once('will-quit', dispose)
  return dispose
}

export const MAC_KEYBOARD_INPUT_SOURCE_CHANGED_NOTIFICATION = INPUT_SOURCE_CHANGED_NOTIFICATION
