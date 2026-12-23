import { translateMain } from '../i18n/main-i18n'
import { app, type BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { sendToMainWindow } from './app-window-routing'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { openAppWindow } from './app-window-factory'
import {
  DASHBOARD_POPOUT_WINDOW_KINDS,
  ownerClosedDashboardPopouts as ownerClosed,
  type DashboardPopoutKind
} from './dashboard-popout-owner-close'

export { closeDashboardPopout, type DashboardPopoutKind } from './dashboard-popout-owner-close'

const KINDS = {
  agents: {
    windowKind: DASHBOARD_POPOUT_WINDOW_KINDS.agents,
    partition: 'orca-dashboard-popout',
    boundsKey: 'dashboardPopoutBounds',
    openChannel: 'dashboard:popoutOpenChanged',
    title: () => translateMain('native.dialog.dashboardTitle', 'Orca Agent Dashboard')
  },
  bots: {
    windowKind: DASHBOARD_POPOUT_WINDOW_KINDS.bots,
    partition: 'orca-bot-dashboard-popout',
    boundsKey: 'botDashboardPopoutBounds',
    openChannel: 'botDashboard:popoutOpenChanged',
    title: () => translateMain('native.dialog.botDashboardTitle', 'Orca Bots board')
  }
} as const

// In-process listeners (the dashboard relays clear their cached snapshot on close).
const popoutOpenListeners = new Set<(kind: DashboardPopoutKind, open: boolean) => void>()

/** Subscribe to one kind's pop-out open/close transitions in the main process. */
export function onDashboardPopoutOpenChanged(
  listener: (open: boolean) => void,
  kind: DashboardPopoutKind = 'agents'
): () => void {
  const scoped = (changed: DashboardPopoutKind, open: boolean): void => {
    if (changed === kind) {
      listener(open)
    }
  }
  popoutOpenListeners.add(scoped)
  return () => popoutOpenListeners.delete(scoped)
}

// The main renderer publishes snapshots only while open; notify its exact trusted window before local listeners.
function broadcastPopoutOpenChanged(kind: DashboardPopoutKind, open: boolean): void {
  sendToMainWindow(KINDS[kind].openChannel, open)
  for (const listener of popoutOpenListeners) {
    listener(kind, open)
  }
}

/** Reuse a native-framed companion window with the main preload and its own popout.html renderer. */
export function createOrFocusDashboardPopout(
  nativeSettings: NativeSettingsProjection | null,
  options: {
    getKeybindings?: () => KeybindingOverrides | undefined
    /** The user closed this window (its close button or shortcut), not its owner or a quit. */
    onUserClose?: () => void
  } = {},
  kind: DashboardPopoutKind = 'agents'
): BrowserWindow {
  const { windowKind, partition, boundsKey, title } = KINDS[kind]
  let markQuit: (() => void) | null = null
  return openAppWindow({
    kind: windowKind,
    html: 'popout.html',
    partition,
    restore: 'own',
    title,
    size: { width: 960, height: 720, minWidth: 480, minHeight: 360 },
    bounds: {
      saved: nativeSettings?.getUI()[boundsKey],
      save: (bounds) =>
        void nativeSettings?.requestCoreWrite({ kind: 'ui', updates: { [boundsKey]: bounds } })
    },
    nativeSettings,
    getKeybindings: options.getKeybindings,
    routeMacAppPaste: true,
    onOpened: (window) => {
      markQuit = () => ownerClosed.add(window)
      app.on('before-quit', markQuit)
      broadcastPopoutOpenChanged(kind, true)
    },
    onClosed: (window) => {
      if (markQuit) {
        app.removeListener('before-quit', markQuit)
      }
      if (!ownerClosed.has(window)) {
        options.onUserClose?.()
      }
      broadcastPopoutOpenChanged(kind, false)
    }
  })
}
