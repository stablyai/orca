import type { KeybindingOverrides } from '#shared/keybindings/types'
import { parseActivityAgentTarget } from '#shared/agent-status/presentation/activity-agent-target'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createOrFocusActivityWindow } from '../window/activity-window'
import { senderIs } from '../window/app-window-registry'
import { selectWorkspace } from '../window/ownership/workspace-selection'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { isFullTrustUIRenderer } from './ui'

export function registerActivityWindowHandlers(
  nativeSettings: NativeSettingsProjection,
  getKeybindings: (() => KeybindingOverrides | undefined) | undefined,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('activityWindow:open', (event): void => {
    if (isFullTrustUIRenderer(event.sender)) {
      createOrFocusActivityWindow(nativeSettings, getKeybindings)
    }
  })
  ipc.handle('activityWindow:openAgent', async (event, raw: unknown): Promise<boolean> => {
    const target = senderIs(event.sender, 'activity') ? parseActivityAgentTarget(raw) : null
    if (!target) {
      return false
    }
    return selectWorkspace(workspaceIdentityOf(target.executionHostId, target.worktreeId), {
      focus: true,
      ownerTabId: target.tabId,
      deliver: (owner) => owner.webContents.send('activityWindow:agentOpened', target)
    })
  })
}
