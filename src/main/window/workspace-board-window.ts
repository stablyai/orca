import type { BrowserWindow } from 'electron'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { translateMain } from '../i18n/main-i18n'
import { openAppWindow } from './app-window-factory'
import { appWindowOfKind } from './app-window-registry'

const workspaceBoardTitle = (): string =>
  translateMain('native.dialog.workspaceBoardTitle', 'Orca Workspace Board')

/** Singleton full-trust window rendering the Workspace Board on its own display. */
export function createOrFocusWorkspaceBoardWindow(
  nativeSettings: NativeSettingsProjection | null,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): BrowserWindow {
  return openAppWindow({
    kind: 'board',
    html: 'index.html',
    restore: 'own',
    title: workspaceBoardTitle,
    size: { width: 1180, height: 760, minWidth: 520, minHeight: 360 },
    bounds: {
      saved: nativeSettings?.getUI().workspaceBoardPopoutBounds,
      save: (bounds) =>
        void nativeSettings?.requestCoreWrite({
          kind: 'ui',
          updates: { workspaceBoardPopoutBounds: bounds }
        })
    },
    nativeSettings,
    getKeybindings: options.getKeybindings
  })
}

export function closeWorkspaceBoardWindow(): void {
  appWindowOfKind('board')?.close()
}
