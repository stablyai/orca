import type { BrowserWindow } from 'electron'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { translateMain } from '../i18n/main-i18n'
import { openAppWindow } from './app-window-factory'
import { appWindowOfKind } from './app-window-registry'

export function createOrFocusActivityWindow(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): BrowserWindow {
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
    getKeybindings
  })
}

export function closeActivityWindow(): void {
  appWindowOfKind('activity')?.close()
}
