import { app, ipcMain } from 'electron'
import { getTrustedUIRendererWindow, isTrustedUIRenderer } from '../ipc/ui'
import { safelyRevealWindow } from '../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import {
  closeTrayAgentPanel,
  isTrayAgentPanelOpen,
  isTrayAgentPanelRenderer,
  readTrayAgentPanelHost,
  readTrayAgentPanelState,
  resizeTrayAgentPanel
} from './tray-agent-panel-window'
import { setTrayProjectCollapsed } from './tray-agent-panel-collapsed'
import {
  isTrayAgentPanelAgentTarget,
  isTrayAgentPanelWorktreeTarget,
  type TrayAgentPanelMenuAction,
  type TrayAgentPanelRevealIntent
} from '../../shared/tray-agent-panel/tray-agent-panel-ipc'

const MENU_ACTIONS = [
  'open',
  'settings',
  'updates',
  'quit-completely',
  'quit'
] as const satisfies readonly TrayAgentPanelMenuAction[]

function isMenuAction(value: unknown): value is TrayAgentPanelMenuAction {
  return MENU_ACTIONS.some((action) => action === value)
}
// A recreated main window mounts its listeners within this; an older intent is stale.
const PENDING_REVEAL_TTL_MS = 15_000
const MAX_PROJECT_KEY_LENGTH = 1024

let pendingReveal: { intent: TrayAgentPanelRevealIntent; expiresAt: number } | null = null

function sendReveal(intent: TrayAgentPanelRevealIntent): void {
  const mainWindow = getTrustedUIRendererWindow()
  if (!mainWindow) {
    // The recreated window pulls this once its listeners are mounted.
    pendingReveal = { intent, expiresAt: Date.now() + PENDING_REVEAL_TTL_MS }
    readTrayAgentPanelHost().showMainWindow()
    return
  }
  safelyRevealWindow(mainWindow)
  mainWindow.webContents.send('ui:trayPanelReveal', intent)
  if (!isBackgroundLaunch()) {
    try {
      app.focus({ steal: true })
    } catch {
      // Best-effort; revealing the window above may already bring it forward.
    }
  }
}

export function registerTrayAgentPanelIpc(): void {
  ipcMain.handle('trayPanel:getState', (event) =>
    isTrayAgentPanelRenderer(event.sender) ? readTrayAgentPanelState() : null
  )
  ipcMain.handle('trayPanel:revealAgent', (event, target: unknown) => {
    if (isTrayAgentPanelRenderer(event.sender) && isTrayAgentPanelAgentTarget(target)) {
      closeTrayAgentPanel()
      sendReveal({ kind: 'agent', target })
    }
  })
  ipcMain.handle('trayPanel:openWorktree', (event, target: unknown) => {
    if (isTrayAgentPanelRenderer(event.sender) && isTrayAgentPanelWorktreeTarget(target)) {
      closeTrayAgentPanel()
      sendReveal({ kind: 'worktree', target })
    }
  })
  ipcMain.handle('trayPanel:setProjectCollapsed', (event, key: unknown, collapsed: unknown) => {
    if (
      !isTrayAgentPanelRenderer(event.sender) ||
      typeof key !== 'string' ||
      key.length > MAX_PROJECT_KEY_LENGTH ||
      typeof collapsed !== 'boolean'
    ) {
      return
    }
    setTrayProjectCollapsed(key, collapsed)
    readTrayAgentPanelHost().source?.refreshNow()
  })
  ipcMain.handle('trayPanel:runMenuAction', (event, action: unknown) => {
    if (isTrayAgentPanelRenderer(event.sender) && isMenuAction(action)) {
      closeTrayAgentPanel()
      readTrayAgentPanelHost().runMenuAction(action)
    }
  })
  ipcMain.handle('trayPanel:reportHeight', (event, height: unknown) => {
    if (isTrayAgentPanelRenderer(event.sender) && typeof height === 'number') {
      resizeTrayAgentPanel(height)
    }
  })
  ipcMain.handle('trayPanel:close', (event) => {
    if (isTrayAgentPanelRenderer(event.sender)) {
      closeTrayAgentPanel()
    }
  })
  // A main window that mounts while the panel is open learns it here, not only from later changes.
  ipcMain.handle('trayPanel:isOpen', (event) =>
    isTrustedUIRenderer(event.sender) ? isTrayAgentPanelOpen() : false
  )
  ipcMain.handle('ui:consumePendingTrayPanelReveal', (event) => {
    if (!isTrustedUIRenderer(event.sender) || !pendingReveal) {
      return null
    }
    const { intent, expiresAt } = pendingReveal
    pendingReveal = null
    return expiresAt >= Date.now() ? intent : null
  })
}
