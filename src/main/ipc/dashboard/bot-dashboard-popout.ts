import { app, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import {
  admitBotBoardOpenArgs,
  admitBotBoardSnapshot,
  type BotBoardSnapshot
} from '../../../shared/bots/bot-board-snapshot'
import {
  closeDashboardPopout,
  createOrFocusDashboardPopout,
  onDashboardPopoutOpenChanged
} from '../../window/dashboard-popout-window'
import {
  appWindowOfKind,
  mainWindow,
  mainWindowWebContents,
  senderIs
} from '../../window/app-window-registry'
import { sendToMainWindow } from '../../window/app-window-routing'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { isFullTrustUIRenderer } from '../ui'
import { BOT_DASHBOARD_POPOUT_IPC_CHANNELS } from '../register-core-handlers/lazy-setup-ipc-handlers'

// Replay immediately on mount; clear on close to avoid showing a previous session.
let lastSnapshot: BotBoardSnapshot | null = null

/** The Bots board pop-out: the Agent Dashboard's relay, with the bot board's own snapshot. */
export function registerBotDashboardPopoutHandlers(
  store: Store,
  keybindings?: KeybindingService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const nativeSettings = createStoreNativeSettingsProjection(store)
  if (ipc === ipcMain) {
    for (const channel of BOT_DASHBOARD_POPOUT_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }

  onDashboardPopoutOpenChanged((open) => {
    if (!open) {
      lastSnapshot = null
    }
  }, 'bots')

  ipc.handle('botDashboardPopout:open', (event): void => {
    if (!isFullTrustUIRenderer(event.sender)) {
      return
    }
    createOrFocusDashboardPopout(
      nativeSettings,
      {
        getKeybindings: () => keybindings?.getOverrides(),
        // Closing the pop-out docks the board again: the next open is the in-window sheet.
        onUserClose: () => dockBotBoard(store)
      },
      'bots'
    )
  })

  // Bots turned off in the main window take the pop-out with them.
  ipc.handle('botDashboardPopout:close', (event): void => {
    if (isFullTrustUIRenderer(event.sender)) {
      closeDashboardPopout('bots')
    }
  })

  // Only the main renderer publishes, as for the Agent Dashboard.
  ipc.handle('botDashboard:publishSnapshot', (event, snapshot: unknown): void => {
    if (mainWindowWebContents() !== event.sender) {
      return
    }
    const admitted = admitBotBoardSnapshot(snapshot)
    if (!admitted) {
      console.warn('[bot-dashboard] rejected malformed snapshot; pop-out keeps its previous board')
      return
    }
    lastSnapshot = admitted
    appWindowOfKind('botDashboard')?.webContents.send('botDashboard:snapshot', admitted)
  })

  // Replay immediately, then request fresh renderer state.
  ipc.handle('botDashboard:requestSnapshot', (event): void => {
    if (!senderIs(event.sender, 'botDashboard')) {
      return
    }
    if (lastSnapshot) {
      event.sender.send('botDashboard:snapshot', lastSnapshot)
    }
    sendToMainWindow('botDashboard:snapshotRequested', null)
  })

  ipc.handle('botDashboard:getPopoutOpen', (event): boolean =>
    mainWindowWebContents() === event.sender ? appWindowOfKind('botDashboard') !== null : false
  )

  // Return to main window: dock the board, close the pop-out, and show the sheet there.
  ipc.handle('botDashboardPopout:reattach', (event): void => {
    if (!senderIs(event.sender, 'botDashboard')) {
      return
    }
    dockBotBoard(store)
    closeDashboardPopout('bots')
    const main = mainWindow()
    if (!main) {
      return
    }
    safelyRevealWindow(main)
    main.webContents.send('ui:openBotDashboard')
    focusApp()
  })

  // A card click opens the bot in the main window, which comes forward as for an agent reveal.
  ipc.handle('botDashboardPopout:openBot', (event, args: unknown): void => {
    const admitted = admitBotBoardOpenArgs(args)
    if (!senderIs(event.sender, 'botDashboard') || !admitted) {
      return
    }
    const main = mainWindow()
    if (!main) {
      return
    }
    safelyRevealWindow(main)
    main.webContents.send('ui:openDashboardBot', admitted)
    focusApp()
  })
}

/** The board's remembered mode back to in-window; every window hears the setting change. */
function dockBotBoard(store: Store): void {
  if (store.getSettings().botDashboardMode !== 'in-window') {
    store.updateSettings({ botDashboardMode: 'in-window' }, { notifyListeners: true })
  }
}

function focusApp(): void {
  if (!isBackgroundLaunch()) {
    try {
      app.focus({ steal: true })
    } catch {
      // Best-effort; the per-window focus above may still bring it forward.
    }
  }
}
