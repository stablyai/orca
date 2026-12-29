import type { BrowserWindow, WebContents } from 'electron'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import {
  parseActivityMirrorUpdate,
  type ActivityMirrorFrame,
  type ActivityMirrorRequest
} from '#shared/window-ownership/activity-window-mirror'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { translateMain } from '../i18n/main-i18n'
import { openAppWindow } from './app-window-factory'
import {
  appWindowByKey,
  fullAppWindows,
  hasFullTrustWindow,
  isAppWindowRendererCrashed,
  mainWindowWebContents,
  onAppWindowsChanged,
  windowOfSender,
  type AppWindowEntry
} from './app-window-registry'

let receiver: WebContents | null = null
let sharedStatusesWindowKey: string | null = null
const watchedPublishers = new Set<number>()

export function createOrFocusActivityWindow(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): BrowserWindow {
  const stopFollowingHide = new Map<string, () => void>()
  let stopWatchingWindows: (() => void) | null = null
  return openAppWindow({
    kind: 'activity',
    html: 'index.html',
    restore: 'own',
    title: () => translateMain('native.dialog.activityTitle', 'Orca Activity'),
    size: { width: 420, height: 720, minWidth: 320, minHeight: 360 },
    bounds: {
      saved: nativeSettings.getUI().activityWindowBounds,
      save: (bounds) =>
        void nativeSettings.requestCoreWrite({
          kind: 'ui',
          updates: { activityWindowBounds: bounds }
        })
    },
    nativeSettings,
    getKeybindings,
    onOpened: (window) => {
      window.setAlwaysOnTop(true, 'floating')
      window.webContents.on('render-process-gone', stopMirror)
      window.on('focus', () => {
        if (window.webContents.isCrashed()) {
          window.webContents.reload()
        }
      })
      const closeWhenAloneOnScreen = (): void =>
        void setImmediate(() => {
          if (
            !window.isDestroyed() &&
            window.isVisible() &&
            fullAppWindows().every((entry) => !entry.window.isVisible())
          ) {
            window.close()
          }
        })
      const followHide = ({ window: full, windowKey }: AppWindowEntry): void => {
        full.on('hide', closeWhenAloneOnScreen)
        stopFollowingHide.set(windowKey, () => {
          if (!full.isDestroyed()) {
            full.off('hide', closeWhenAloneOnScreen)
          }
        })
      }
      for (const entry of fullAppWindows()) {
        followHide(entry)
      }
      stopWatchingWindows = onAppWindowsChanged(({ type, entry }) => {
        if (entry.trust !== 'full' || window.isDestroyed()) {
          return
        }
        if (type === 'registered') {
          followHide(entry)
          return
        }
        stopFollowingHide.get(entry.windowKey)?.()
        stopFollowingHide.delete(entry.windowKey)
        if (!hasFullTrustWindow()) {
          window.close()
        } else if (!appWindowByKey(entry.windowKey)) {
          publisherGone(entry.windowKey)
        }
      })
    },
    onClosed: () => {
      stopWatchingWindows?.()
      for (const stop of stopFollowingHide.values()) {
        stop()
      }
      stopFollowingHide.clear()
      stopMirror()
    }
  })
}

function liveReceiver(): WebContents | null {
  return receiver && !receiver.isDestroyed() && !receiver.isCrashed() ? receiver : null
}

function publisherOf(sender: WebContents): AppWindowEntry | null {
  const entry = windowOfSender(sender)
  return entry?.trust === 'full' && !isAppWindowRendererCrashed(entry) ? entry : null
}

function sharedStatusesWindow(): string | null {
  const current = sharedStatusesWindowKey ? appWindowByKey(sharedStatusesWindowKey) : null
  if (current && !isAppWindowRendererCrashed(current)) {
    return current.windowKey
  }
  const windows = fullAppWindows().filter((entry) => !isAppWindowRendererCrashed(entry))
  const main = mainWindowWebContents()
  sharedStatusesWindowKey =
    (windows.find((entry) => entry.webContentsId === main?.id) ?? windows[0])?.windowKey ?? null
  return sharedStatusesWindowKey
}

function requestFor(entry: AppWindowEntry): ActivityMirrorRequest {
  return { sharedStatuses: sharedStatusesWindow() === entry.windowKey }
}

function stopMirror(): void {
  receiver = null
  sharedStatusesWindowKey = null
  for (const entry of fullAppWindows()) {
    entry.window.webContents.send('activityWindow:mirrorStop')
  }
}

function publisherGone(windowKey: string): void {
  liveReceiver()?.send('activityWindow:windowGone', windowKey)
  if (sharedStatusesWindowKey !== windowKey) {
    return
  }
  sharedStatusesWindowKey = null
  const next = sharedStatusesWindow()
  const entry = next ? appWindowByKey(next) : null
  if (entry && liveReceiver()) {
    entry.window.webContents.send('activityWindow:mirrorRequest', requestFor(entry))
  }
}

function watchPublisher(entry: AppWindowEntry): void {
  const contents = entry.window.webContents
  if (watchedPublishers.has(contents.id)) {
    return
  }
  watchedPublishers.add(contents.id)
  const onGone = (): void => publisherGone(entry.windowKey)
  contents.on('render-process-gone', onGone)
  contents.once('destroyed', () => {
    watchedPublishers.delete(contents.id)
    contents.off('render-process-gone', onGone)
  })
}

export function receiveActivityMirror(sender: WebContents): void {
  if (windowOfSender(sender)?.kind !== 'activity') {
    return
  }
  receiver = sender
  for (const entry of fullAppWindows()) {
    if (!isAppWindowRendererCrashed(entry)) {
      watchPublisher(entry)
      entry.window.webContents.send('activityWindow:mirrorRequest', requestFor(entry))
    }
  }
}

export function activityMirrorRequestFor(sender: WebContents): ActivityMirrorRequest | null {
  const entry = publisherOf(sender)
  if (!entry || !liveReceiver()) {
    return null
  }
  watchPublisher(entry)
  return requestFor(entry)
}

export function relayActivityMirrorUpdate(sender: WebContents, raw: unknown): void {
  const entry = publisherOf(sender)
  const target = liveReceiver()
  const update = entry && target ? parseActivityMirrorUpdate(raw) : null
  if (entry && target && update) {
    const frame: ActivityMirrorFrame = { ...update, windowKey: entry.windowKey }
    target.send('activityWindow:mirrorFrame', frame)
  }
}
