import { translateMain } from '../i18n/main-i18n'
import type { BrowserWindow } from 'electron'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { openAppWindow } from './app-window-factory'
import { appWindowOfKind } from './app-window-registry'

export function createOrFocusWorkspaceSpaceWindow(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): BrowserWindow {
  return openAppWindow({
    kind: 'space',
    html: 'space.html',
    partition: 'orca-workspace-space-window',
    restore: 'none',
    title: () => translateMain('native.dialog.spaceTitle', 'Orca Space Beta'),
    size: { width: 1180, height: 820, minWidth: 700, minHeight: 520 },
    nativeSettings,
    getKeybindings,
    onClosed: () => {
      // A replacement already open means the renderer's Space window is still there.
      if (!appWindowOfKind('space')) {
        sendToTrustedUIRenderer('workspaceSpace:windowClosed', null)
      }
    }
  })
}

export function closeWorkspaceSpaceWindow(): void {
  appWindowOfKind('space')?.close()
}
