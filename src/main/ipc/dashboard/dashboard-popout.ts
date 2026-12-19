import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { DashboardSnapshot } from '../../../shared/agent-status/presentation/dashboard-snapshot'
import { isDashboardAppTheme } from '../../../shared/plugins/appearance/dashboard-app-theme'
import {
  createOrFocusDashboardPopout,
  closeDashboardPopout,
  onDashboardPopoutOpenChanged
} from '../../window/dashboard-popout-window'
import { appWindowOfKind, mainWindowWebContents, senderIs } from '../../window/app-window-registry'
import { sendToMainWindow } from '../../window/app-window-routing'
import { mainProcessState as state } from '../../startup/main-process-state'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { selectWorkspace } from '../../window/ownership/workspace-selection'
import { isFullTrustUIRenderer, isFullTrustUIRendererMainFrame } from '../ui'
import {
  admitDashboardSnapshot,
  isDashboardPaneKey,
  isDashboardRevealAgentArgs
} from './dashboard-payload-validation'

// Replay immediately on mount; clear on close to avoid showing a previous session.
let lastSnapshot: DashboardSnapshot | null = null

function isDashboardEnabled(store: Store): boolean {
  return store.getSettings().experimentalAgentDashboardPopout === true
}

export function registerDashboardPopoutHandlers(
  store: Store,
  keybindings?: KeybindingService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const nativeSettings = createStoreNativeSettingsProjection(store)
  if (ipc === ipcMain) {
    ipcMain.removeHandler('dashboardPopout:open')
    ipcMain.removeHandler('dashboard:publishSnapshot')
    ipcMain.removeHandler('dashboard:publishAppTheme')
    ipcMain.removeHandler('dashboard:requestSnapshot')
    ipcMain.removeHandler('dashboard:getPopoutOpen')
    ipcMain.removeHandler('dashboardPopout:revealAgent')
    ipcMain.removeHandler('dashboardPopout:ackAgent')
  }

  onDashboardPopoutOpenChanged((open) => {
    if (!open) {
      lastSnapshot = null
    }
  })
  store.onSettingsChanged((updates, settings) => {
    if (
      'experimentalAgentDashboardPopout' in updates &&
      settings.experimentalAgentDashboardPopout !== true
    ) {
      lastSnapshot = null
      closeDashboardPopout()
    }
  })

  ipc.handle('dashboardPopout:open', (event): void => {
    if (!isFullTrustUIRenderer(event.sender) || !isDashboardEnabled(store)) {
      return
    }
    createOrFocusDashboardPopout(nativeSettings, {
      getKeybindings: () => keybindings?.getOverrides()
    })
  })

  // Only the main renderer publishes dashboard snapshots until O1 picks a single publisher.
  ipc.handle('dashboard:publishSnapshot', (event, snapshot: unknown): void => {
    if (mainWindowWebContents() !== event.sender || !isDashboardEnabled(store)) {
      return
    }
    const admitted = admitDashboardSnapshot(snapshot)
    // Explain stale replays instead of silently discarding malformed snapshots.
    if (!admitted) {
      console.warn('[dashboard] rejected malformed snapshot; pop-out keeps its previous board')
      return
    }
    if (admitted.droppedCardCount > 0) {
      console.warn(`[dashboard] dropped ${admitted.droppedCardCount} invalid card(s) from snapshot`)
    }
    // Retain omitted unchanged icons for newly mounting popouts; live forwards stay sparse.
    lastSnapshot =
      admitted.snapshot.repoIconsByRepoId === undefined && lastSnapshot?.repoIconsByRepoId
        ? { ...admitted.snapshot, repoIconsByRepoId: lastSnapshot.repoIconsByRepoId }
        : admitted.snapshot
    appWindowOfKind('dashboard')?.webContents.send('dashboard:snapshot', admitted.snapshot)
  })

  ipc.handle('dashboard:publishAppTheme', (event, selection: unknown): void => {
    if (
      mainWindowWebContents() !== event.sender ||
      !isFullTrustUIRendererMainFrame(event) ||
      !isDashboardEnabled(store)
    ) {
      return
    }
    if (selection === null || isDashboardAppTheme(selection)) {
      appWindowOfKind('dashboard')?.webContents.send(
        'dashboard:appTheme',
        selection && { anchorId: selection.anchorId, themeId: selection.themeId }
      )
    }
  })

  // Replay immediately, then request fresh renderer state.
  ipc.handle('dashboard:requestSnapshot', (event): void => {
    if (!senderIs(event.sender, 'dashboard') || !isDashboardEnabled(store)) {
      return
    }
    if (lastSnapshot) {
      event.sender.send('dashboard:snapshot', lastSnapshot)
    }
    sendToMainWindow('dashboard:snapshotRequested', null)
  })

  ipc.handle('dashboard:getPopoutOpen', (event): boolean =>
    mainWindowWebContents() === event.sender && isDashboardEnabled(store)
      ? appWindowOfKind('dashboard') !== null
      : false
  )

  // Acknowledge in the main store so popout views also mute sidebar rows.
  ipc.handle('dashboardPopout:ackAgent', (event, args: unknown): void => {
    const ack = args && typeof args === 'object' ? args : {}
    const paneKey = 'paneKey' in ack ? ack.paneKey : undefined
    if (
      !senderIs(event.sender, 'dashboard') ||
      !isDashboardEnabled(store) ||
      !isDashboardPaneKey(paneKey)
    ) {
      return
    }
    sendToMainWindow('ui:ackDashboardAgent', {
      paneKey,
      intent: 'intent' in ack && ack.intent === 'explicit' ? 'explicit' : 'view'
    })
  })

  ipc.handle('dashboardPopout:revealAgent', (event, args: unknown): void => {
    if (
      !senderIs(event.sender, 'dashboard') ||
      !isDashboardEnabled(store) ||
      !isDashboardRevealAgentArgs(args)
    ) {
      return
    }
    const workspaceIdentity =
      state.core.runtime?.resolveWorkspaceIdentity(args.worktreeId, args.executionHostId) ??
      workspaceIdentityFor(args.worktreeId, args.executionHostId)
    void selectWorkspace(workspaceIdentity, {
      focus: true,
      deliver: (targetWindow) => {
        targetWindow.webContents.send('ui:revealDashboardAgent', args)
      }
    })
  })
}
