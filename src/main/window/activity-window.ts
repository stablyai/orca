import type { BrowserWindow } from 'electron'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { translateMain } from '../i18n/main-i18n'
import { openAppWindow } from './app-window-factory'
import {
  appWindowByKey,
  appWindowOfKind,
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
  window.once('closed', unsubscribe)
}
