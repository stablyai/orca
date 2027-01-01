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
} from '#shared/keybindings/keyboard-layout-events'
import {
  getMacShortcutLayout,
  setMacShortcutLayout,
  type MacShortcutLayout
} from '#shared/keybindings/mac-shortcut-layout'
import {
  invalidateMacKeyboardLayoutSnapshot,
  readMacKeyboardLayoutSnapshot,
  setMacKeyboardLayoutSnapshotCaching,
  waitForMacKeyboardLayoutSnapshotIdle
} from '../../keyboard/macos-keyboard-layout-snapshot'
import { readMacKeyboardType } from './macos-keyboard-type'

const INPUT_SOURCE_CHANGED_NOTIFICATION =
  'com.apple.Carbon.TISNotifySelectedKeyboardInputSourceChanged'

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
  let subscriptionId: number
  let generation = 0
  const broadcast = (event: KeyboardLayoutChangeEvent): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        sendToRenderer(window.webContents, KEYBOARD_LAYOUT_CHANGED_CHANNEL, event)
      }
    }
  }
  const shortcutSubscribers = new Set<WebContents>()
  const publishShortcutLayout = (layout: MacShortcutLayout): void => {
    if (layout === getMacShortcutLayout()) {
      return
    }
    setMacShortcutLayout(layout)
    for (const contents of shortcutSubscribers) {
      sendToRenderer(contents, MAC_SHORTCUT_LAYOUT_CHANNEL, layout)
    }
  }
  const refreshShortcutLayout = async (): Promise<void> => {
    const requested = generation
    const snapshot = await readMacKeyboardLayoutSnapshot()
    if (!disposed && requested === generation) {
      publishShortcutLayout(snapshot?.keyCharacters)
    }
  }
  const subscribeToShortcutLayout = ({ sender, senderFrame }: IpcMainEvent): void => {
    if (sender.isDestroyed() || senderFrame === null || senderFrame !== sender.mainFrame) {
      return
    }
    if (!shortcutSubscribers.has(sender)) {
      shortcutSubscribers.add(sender)
      sender.once('destroyed', () => shortcutSubscribers.delete(sender))
    }
    sendToRenderer(sender, MAC_SHORTCUT_LAYOUT_CHANNEL, getMacShortcutLayout())
  }
  // Input-source notifications are system-wide. Leave renderers invalidated until Orca needs the layout.
  let pendingRefresh: number | null = null
  let awaitingPreviousRead = false
  const refreshOnFocus = (): void => {
    if (awaitingPreviousRead || disposed) {
      return
    }
    if (pendingRefresh !== null) {
      const current = pendingRefresh
      pendingRefresh = null
      broadcast({ phase: 'refresh', generation: current })
    }
    // Answered from the cache unless the layout or the keyboard changed.
    void refreshShortcutLayout()
  }
  const refreshAfterCurrentRead = async (nextGeneration: number): Promise<void> => {
    await waitForMacKeyboardLayoutSnapshotIdle()
    if (!disposed && nextGeneration === generation) {
      awaitingPreviousRead = false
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
        awaitingPreviousRead = true
        publishShortcutLayout(undefined)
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
    ipcMain.removeListener(MAC_SHORTCUT_LAYOUT_CHANNEL, subscribeToShortcutLayout)
    publishShortcutLayout(undefined)
    try {
      systemPreferences.unsubscribeNotification(subscriptionId)
    } catch {
      // Native notification teardown is best-effort during process exit.
    }
    setMacKeyboardLayoutSnapshotCaching(null)
  }
  ipcMain.on(MAC_SHORTCUT_LAYOUT_CHANNEL, subscribeToShortcutLayout)
  app.on('browser-window-focus', refreshOnFocus)
  app.once('will-quit', dispose)
  if (BrowserWindow.getFocusedWindow()) {
    refreshOnFocus()
  }
  return dispose
}
