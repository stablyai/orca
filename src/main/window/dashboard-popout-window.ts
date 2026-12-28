import { translateMain } from '../i18n/main-i18n'
import type { BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { sendToMainWindow } from './app-window-routing'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { openAppWindow } from './app-window-factory'
import { appWindowOfKind } from './app-window-registry'

// In-process listeners (the dashboard relay clears its cached snapshot on close).
const popoutOpenListeners = new Set<(open: boolean) => void>()

/** Subscribe to pop-out open/close transitions in the main process. */
export function onDashboardPopoutOpenChanged(listener: (open: boolean) => void): () => void {
  popoutOpenListeners.add(listener)
  return () => popoutOpenListeners.delete(listener)
}

// The main renderer publishes snapshots only while open; notify its exact trusted window before local listeners.
function broadcastPopoutOpenChanged(open: boolean): void {
  sendToMainWindow('dashboard:popoutOpenChanged', open)
  for (const listener of popoutOpenListeners) {
    listener(open)
  }
}

const dashboardTitle = (): string =>
  translateMain('native.dialog.dashboardTitle', 'Orca Agent Dashboard')

/** Reuse a native-framed companion window with the main preload and its own popout.html renderer. */
export function createOrFocusDashboardPopout(
  nativeSettings: NativeSettingsProjection | null,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): BrowserWindow {
  return openAppWindow({
    kind: 'dashboard',
    html: 'popout.html',
    partition: 'orca-dashboard-popout',
    restore: 'own',
    title: dashboardTitle,
    size: { width: 960, height: 720, minWidth: 480, minHeight: 360 },
    bounds: {
      saved: nativeSettings?.getUI().dashboardPopoutBounds,
      save: (bounds) =>
        void nativeSettings?.requestCoreWrite({
          kind: 'ui',
          updates: { dashboardPopoutBounds: bounds }
        })
    },
    nativeSettings,
    getKeybindings: options.getKeybindings,
    routeMacAppPaste: true,
    onOpened: (window) => {
      window.webContents.ipc.on('dashboard:lostPreviewInput', (event, id: unknown) => {
        if (
          event.senderFrame === window.webContents.mainFrame &&
          typeof id === 'string' &&
          id.length <= 4096
        ) {
          sendToMainWindow('dashboard:lostPreviewInput', id)
        }
      })
      broadcastPopoutOpenChanged(true)
    },
    onClosed: () => broadcastPopoutOpenChanged(false)
  })
}

/** Close with the owning main window so the dashboard cannot become orphaned. */
export function closeDashboardPopout(): void {
  appWindowOfKind('dashboard')?.close()
}
