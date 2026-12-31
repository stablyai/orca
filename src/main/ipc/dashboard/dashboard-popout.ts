import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { DashboardSnapshot } from '#shared/agent-status/presentation/dashboard-snapshot'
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
import { isFullTrustUIRenderer } from '../ui'
import { isFiniteNumber } from '#shared/validation/finite-number'
import {
  admitDashboardSnapshot,
  isDashboardPaneKey,
  isDashboardRevealAgentArgs
} from './dashboard-payload-validation'

// Replay immediately on mount; clear on close to avoid showing a previous session.
let lastSnapshot: DashboardSnapshot | null = null

export function hasDashboardPreview(ptyId: string): boolean {
  return lastSnapshot?.cards.some((card) => card.ptyId === ptyId) ?? false
}

function isDashboardEnabled(nativeSettings: NativeSettingsProjection): boolean {
  return nativeSettings.getSettings().experimentalAgentDashboardPopout === true
}

export function registerDashboardPopoutHandlers(
  nativeSettings: NativeSettingsProjection,
  keybindings: () => KeybindingService | undefined,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('dashboardPopout:open')
    ipcMain.removeHandler('dashboard:publishSnapshot')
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
  nativeSettings.onSettingsChanged((updates, settings) => {
    if (
      ('experimentalAgentDashboardPopout' in updates &&
        settings.experimentalAgentDashboardPopout !== true) ||
      ('experimentalAgentDashboardMode' in updates &&
        settings.experimentalAgentDashboardMode !== 'popout')
    ) {
      lastSnapshot = null
      closeDashboardPopout()
    }
  })

  ipc.handle('dashboardPopout:open', (event): void => {
    if (!isFullTrustUIRenderer(event.sender) || !isDashboardEnabled(nativeSettings)) {
      return
    }
    createOrFocusDashboardPopout(nativeSettings, {
      getKeybindings: () => keybindings()?.getOverrides()
    })
  })

  // Only the main renderer publishes dashboard snapshots.
  ipc.handle('dashboard:publishSnapshot', (event, snapshot: unknown): void => {
    if (mainWindowWebContents() !== event.sender || !isDashboardEnabled(nativeSettings)) {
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

  // Replay immediately, then request fresh renderer state.
  ipc.handle('dashboard:requestSnapshot', (event): void => {
    if (!senderIs(event.sender, 'dashboard') || !isDashboardEnabled(nativeSettings)) {
      return
    }
    if (lastSnapshot) {
      event.sender.send('dashboard:snapshot', lastSnapshot)
    }
    sendToMainWindow('dashboard:snapshotRequested', null)
  })

  ipc.handle('dashboard:getPopoutOpen', (event): boolean =>
    mainWindowWebContents() === event.sender && isDashboardEnabled(nativeSettings)
      ? appWindowOfKind('dashboard') !== null
      : false
  )

  // Acknowledge in the main store so popout views also mute sidebar rows.
  ipc.handle('dashboardPopout:ackAgent', (event, args: unknown): void => {
    const ack = args && typeof args === 'object' ? args : {}
    const paneKey = 'paneKey' in ack ? ack.paneKey : undefined
    if (
      !senderIs(event.sender, 'dashboard') ||
      !isDashboardEnabled(nativeSettings) ||
      !isDashboardPaneKey(paneKey)
    ) {
      return
    }
    sendToMainWindow('ui:ackDashboardAgent', {
      paneKey,
      intent: 'intent' in ack && ack.intent === 'explicit' ? 'explicit' : 'view',
      ...('shownStateAt' in ack && isFiniteNumber(ack.shownStateAt)
        ? { shownStateAt: ack.shownStateAt }
        : {})
    })
  })

  ipc.handle('dashboardPopout:revealAgent', (event, args: unknown): void => {
    if (
      !senderIs(event.sender, 'dashboard') ||
      !isDashboardEnabled(nativeSettings) ||
      !isDashboardRevealAgentArgs(args)
    ) {
      return
    }
    const workspaceIdentity =
      state.core.runtime?.parts.catalog.resolveWorkspaceIdentity(
        args.worktreeId,
        args.executionHostId
      ) ?? workspaceIdentityFor(args.worktreeId, args.executionHostId)
    void selectWorkspace(workspaceIdentity, {
      focus: true,
      deliver: (targetWindow) => {
        targetWindow.webContents.send('ui:revealDashboardAgent', args)
      }
    })
  })
}
