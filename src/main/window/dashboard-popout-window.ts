import { translateMain } from '../i18n/main-i18n'
import { app, type BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { sendToMainWindow } from './app-window-routing'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { openAppWindow } from './app-window-factory'
import { appWindowOfKind } from './app-window-registry'

/** The Agent Dashboard's pop-out, or the Bots board's: one companion window each, same chrome. */
export type DashboardPopoutKind = 'agents' | 'bots'

const KINDS = {
  agents: {
    windowKind: 'dashboard',
    partition: 'orca-dashboard-popout',
    boundsKey: 'dashboardPopoutBounds',
    openChannel: 'dashboard:popoutOpenChanged',
    title: () => translateMain('native.dialog.dashboardTitle', 'Orca Agent Dashboard')
  },
  bots: {
    windowKind: 'botDashboard',
    partition: 'orca-bot-dashboard-popout',
    boundsKey: 'botDashboardPopoutBounds',
    openChannel: 'botDashboard:popoutOpenChanged',
    title: () => translateMain('native.dialog.botDashboardTitle', 'Orca Bots board')
  }
} as const

/** Live pop-out of one board, or null. */
export function getDashboardPopoutWindow(
  kind: DashboardPopoutKind = 'agents'
): BrowserWindow | null {
  return appWindowOfKind(KINDS[kind].windowKind)
}

/** Either board's pop-out, for what every board window needs (settings, clipboard text). */
export { isDashboardPopoutSender as isAnyDashboardPopoutRenderer } from './app-window-registry'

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

// A quit, or the owning main window closing, takes a pop-out along; that is not the user's choice.
const ownerClosed = new WeakSet<BrowserWindow>()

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

/** Close one board's pop-out; with no kind, both, as the owning main window closes. Not a user close. */
export function closeDashboardPopout(kind?: DashboardPopoutKind): void {
  for (const each of kind ? [kind] : (['agents', 'bots'] as const)) {
    const window = getDashboardPopoutWindow(each)
    if (window) {
      ownerClosed.add(window)
      window.close()
    }
  }
}
