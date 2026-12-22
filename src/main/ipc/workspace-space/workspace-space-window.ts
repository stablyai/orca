import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRenderer } from '../ui'
import { createOrFocusWorkspaceSpaceWindow } from '../../window/workspace-space-window'
import { appWindowOfKind, mainWindow, senderIs } from '../../window/app-window-registry'
import { sendToMainWindow } from '../../window/app-window-routing'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { normalizeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isWorkspaceSpaceChange } from '../../../shared/workspace-disk-space/workspace-space-change'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import { selectWorkspace } from '../../window/ownership/workspace-selection'
import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

export function registerWorkspaceSpaceWindowHandlers(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    for (const channel of [
      'workspaceSpace:openWindow',
      'workspaceSpace:publishWindowState',
      'workspaceSpace:requestWindowState',
      'workspaceSpace:revealWorktree',
      'workspaceSpace:requestWorktreeRefresh',
      'workspaceSpace:requestIssueRefresh',
      'workspaceSpace:publishWindowAnalysis'
    ]) {
      ipcMain.removeHandler(channel)
    }
  }

  ipc.handle('workspaceSpace:openWindow', (event): void => {
    if (isFullTrustUIRenderer(event.sender)) {
      createOrFocusWorkspaceSpaceWindow(nativeSettings, getKeybindings)
    }
  })
  ipc.handle('workspaceSpace:publishWindowState', (event, state: unknown): void => {
    if (isFullTrustUIRenderer(event.sender)) {
      appWindowOfKind('space')?.webContents.send('workspaceSpace:windowState', state)
    }
  })
  ipc.handle('workspaceSpace:requestWindowState', (event): void => {
    if (senderIs(event.sender, 'space')) {
      sendToMainWindow('workspaceSpace:windowStateRequested')
    }
  })
  ipc.handle(
    'workspaceSpace:revealWorktree',
    async (event, worktreeId: unknown, hostId: unknown, change: unknown): Promise<void> => {
      if (
        !senderIs(event.sender, 'space') &&
        (change === undefined || !isFullTrustUIRenderer(event.sender))
      ) {
        return
      }
      if (typeof worktreeId !== 'string' || !worktreeId) {
        return
      }
      if (hostId !== undefined && typeof hostId !== 'string') {
        return
      }
      if (change !== undefined && !isWorkspaceSpaceChange(change)) {
        return
      }
      const executionHostId = normalizeExecutionHostId(hostId)
      if (hostId !== undefined && executionHostId === null) {
        return
      }
      if (change !== undefined) {
        const args = [worktreeId, executionHostId, change] as const
        const delivered =
          executionHostId &&
          (await selectWorkspace(workspaceIdentityOf(executionHostId, worktreeId), {
            focus: true,
            deliver: (owner) => owner.webContents.send('workspaceSpace:revealWorktree', ...args)
          }))
        if (!delivered) {
          throw new Error('Workspace owner unavailable')
        }
        return
      }
      const main = mainWindow()
      if (!main) {
        return
      }
      if (!isBackgroundLaunch()) {
        safelyRevealWindow(main)
      }
      main.webContents.send(
        'workspaceSpace:revealWorktree',
        worktreeId,
        executionHostId ?? undefined,
        change
      )
    }
  )
  ipc.handle('workspaceSpace:requestWorktreeRefresh', (event): void => {
    if (senderIs(event.sender, 'space')) {
      sendToMainWindow('workspaceSpace:worktreeRefreshRequested')
    }
  })
  // Why: the main window owns issueCache and publishes it to the Space window; Space asks rather than writing its own copy.
  ipc.handle(
    'workspaceSpace:requestIssueRefresh',
    (event, worktreeId: unknown, hostId: unknown): void => {
      if (!senderIs(event.sender, 'space') || typeof worktreeId !== 'string') {
        return
      }
      if (hostId !== undefined && typeof hostId !== 'string') {
        return
      }
      const executionHostId = normalizeExecutionHostId(hostId)
      if (hostId !== undefined && executionHostId === null) {
        return
      }
      sendToMainWindow(
        'workspaceSpace:issueRefreshRequested',
        worktreeId,
        executionHostId ?? undefined
      )
    }
  )
  ipc.handle('workspaceSpace:publishWindowAnalysis', (event, analysis: unknown): void => {
    if (senderIs(event.sender, 'space') && analysis && typeof analysis === 'object') {
      sendToMainWindow('workspaceSpace:windowAnalysis', analysis)
    }
  })
}
