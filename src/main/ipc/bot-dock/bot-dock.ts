// Relays the Bot Dock: the main window feeds it the bots and their state, and the dock asks the main
// window to open a bot. Each channel takes only its own side's sender, only while the setting is on.
import { app, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import {
  admitBotDockOpenRequest,
  admitBotDockPictures,
  admitBotDockSnapshot,
  type BotDockPictures,
  type BotDockSide,
  type BotDockSnapshot
} from '../../../shared/bots/bot-dock-snapshot'
import {
  closeBotDock,
  getBotDockWindow,
  isBotDockRenderer,
  isBotDockSupported,
  openBotDock,
  setBotDockBotCount,
  setBotDockExpanded,
  setBotDockSide
} from '../../window/bot-dock-window'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { getTrustedUIRendererWindow, isTrustedUIRenderer } from '../ui'
import { BOT_DOCK_IPC_CHANNELS } from './bot-dock-channels'

// Replayed to a dock that (re)loads; cleared when it closes so a new one never shows an old list.
let lastSnapshot: BotDockSnapshot | null = null
let lastPictures: BotDockPictures | null = null

function sideOf(store: Store): BotDockSide {
  return store.getSettings().botDockSide === 'left' ? 'left' : 'right'
}

function isEnabled(store: Store): boolean {
  return store.getSettings().experimentalBotDock === true && isBotDockSupported()
}

function close(): void {
  lastSnapshot = null
  lastPictures = null
  closeBotDock()
}

export function registerBotDockHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const channel of BOT_DOCK_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
  store.onSettingsChanged((updates) => {
    if ('experimentalBotDock' in updates && !isEnabled(store)) {
      close()
    } else if ('botDockSide' in updates) {
      setBotDockSide(sideOf(store))
    }
  })

  // Settings asks, so it can say why the switch does nothing here.
  ipc.handle('botDock:supported', (): boolean => isBotDockSupported())

  ipc.handle('botDock:open', (event): void => {
    if (isTrustedUIRenderer(event.sender) && isEnabled(store)) {
      openBotDock(sideOf(store))
    }
  })

  ipc.handle('botDock:close', (event): void => {
    if (isTrustedUIRenderer(event.sender)) {
      close()
    }
  })

  ipc.handle('botDock:publishSnapshot', (event, raw: unknown): void => {
    if (!isTrustedUIRenderer(event.sender) || !isEnabled(store)) {
      return
    }
    const snapshot = admitBotDockSnapshot(raw)
    if (!snapshot) {
      console.warn('[bot-dock] rejected a malformed snapshot; the dock keeps its last one')
      return
    }
    lastSnapshot = snapshot
    setBotDockBotCount(snapshot.bots.length)
    getBotDockWindow()?.webContents.send('botDock:snapshot', snapshot)
  })

  ipc.handle('botDock:publishPictures', (event, raw: unknown): void => {
    if (!isTrustedUIRenderer(event.sender) || !isEnabled(store)) {
      return
    }
    const pictures = admitBotDockPictures(raw)
    if (!pictures) {
      console.warn('[bot-dock] rejected malformed pictures; the dock keeps its last ones')
      return
    }
    lastPictures = pictures
    getBotDockWindow()?.webContents.send('botDock:pictures', pictures)
  })

  ipc.handle('botDock:requestSnapshot', (event): void => {
    if (!isBotDockRenderer(event.sender)) {
      return
    }
    if (lastSnapshot) {
      event.sender.send('botDock:snapshot', lastSnapshot)
    }
    if (lastPictures) {
      event.sender.send('botDock:pictures', lastPictures)
    }
  })

  ipc.handle('botDock:setExpanded', (event, expanded: unknown): void => {
    if (isBotDockRenderer(event.sender) && typeof expanded === 'boolean') {
      setBotDockExpanded(expanded)
    }
  })

  // A click on a bot is the owner choosing it, so the main window comes forward as for a notification.
  ipc.handle('botDock:openBot', (event, raw: unknown): void => {
    const request = admitBotDockOpenRequest(raw)
    if (!isBotDockRenderer(event.sender) || !isEnabled(store) || !request) {
      return
    }
    const mainWindow = getTrustedUIRendererWindow()
    if (!mainWindow) {
      return
    }
    safelyRevealWindow(mainWindow)
    mainWindow.webContents.send('ui:openBotFromDock', request)
    if (!isBackgroundLaunch()) {
      try {
        app.focus({ steal: true })
      } catch {
        // Best-effort; revealing the window may already have brought it forward.
      }
    }
  })
}
