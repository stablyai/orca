import { ipcMain } from 'electron'
import { isFullTrustUIRenderer } from '../ipc/ui'
import { mainWindowWebContents } from '../window/app-window-registry'
import { ownerWindow } from '../window/app-window-routing'
import { selectWorkspace } from '../window/ownership/workspace-selection'
import { mainProcessState as state } from '../startup/main-process-state'
import { workspaceIdentityFor } from '../runtime/window-ownership/workspace-identity-resolution'
import { normalizeExecutionHostId } from '../../shared/execution-host/execution-host'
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
  const { worktreeId } = intent.target
  const executionHostId = normalizeExecutionHostId(intent.target.hostId) ?? undefined
  const workspace =
    state.core.runtime?.resolveWorkspaceIdentity(worktreeId, executionHostId) ??
    workspaceIdentityFor(worktreeId, executionHostId)
  if (!ownerWindow(workspace)) {
    // The recreated main window pulls this once its listeners are mounted.
    pendingReveal = { intent, expiresAt: Date.now() + PENDING_REVEAL_TTL_MS }
    readTrayAgentPanelHost().showMainWindow()
    return
  }
  // Same routing as a dashboard reveal: the window that owns the workspace takes it, focused.
  void selectWorkspace(workspace, {
    focus: true,
    deliver: (window) => window.webContents.send('ui:trayPanelReveal', intent)
  })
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
    isFullTrustUIRenderer(event.sender) ? isTrayAgentPanelOpen() : false
  )
  ipcMain.handle('ui:consumePendingTrayPanelReveal', (event) => {
    // Only a recreated main window is waiting for one; a workspace window opening meanwhile is not.
    if (mainWindowWebContents() !== event.sender || !pendingReveal) {
      return null
    }
    const { intent, expiresAt } = pendingReveal
    pendingReveal = null
    return expiresAt >= Date.now() ? intent : null
  })
}
