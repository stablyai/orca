import { app, webContents, type BrowserWindow, type WebContents } from 'electron'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { translateMain } from '../i18n/main-i18n'
import { openAppWindow } from './app-window-factory'
import {
  appWindowByKey,
  appWindowOfKind,
  fullAppWindows,
  hasFullTrustWindow,
  isFullAppWindowKind,
  onAppWindowsChanged
} from './app-window-registry'

export function createOrFocusActivityWindow(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): BrowserWindow {
  const open = appWindowOfKind('activity')
  const window = openAppWindow({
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
    getKeybindings
  })
  if (window !== open) {
    // Kept over every app's windows, like a palette: macOS floats it, Windows and X11 keep it topmost; Wayland ignores it.
    window.setAlwaysOnTop(true, 'floating')
    followWorkspaceWindows(window)
  }
  return window
}

/** It lists the workspace windows' agents: it drops a closed window's and closes with the last one. */
function followWorkspaceWindows(window: BrowserWindow): void {
  const unsubscribe = onAppWindowsChanged(({ type, entry }) => {
    if (type !== 'unregistered' || !isFullAppWindowKind(entry.kind) || window.isDestroyed()) {
      return
    }
    if (!hasFullTrustWindow()) {
      window.close()
    } else if (!appWindowByKey(entry.windowKey)) {
      window.webContents.send('activityWindow:windowClosed', entry.windowKey)
    }
  })
  // A crashed renderer stays registered for its reload, but its rows are no longer current.
  const onRendererGone = (_event: unknown, contents: WebContents): void => {
    const gone = fullAppWindows().find((candidate) => candidate.webContentsId === contents.id)
    if (gone && !window.isDestroyed()) {
      window.webContents.send('activityWindow:windowClosed', gone.windowKey)
    }
  }
  // Its own pagehide notice never comes after a crash, so the workspace windows hear it from here.
  const tellPublishers = (): void => {
    for (const entry of fullAppWindows()) {
      webContents.fromId(entry.webContentsId)?.send('activityWindow:activityGone')
    }
  }
  window.webContents.on('render-process-gone', tellPublishers)
  app.on('render-process-gone', onRendererGone)
  window.once('closed', () => {
    unsubscribe()
    app.off('render-process-gone', onRendererGone)
    tellPublishers()
  })
}
