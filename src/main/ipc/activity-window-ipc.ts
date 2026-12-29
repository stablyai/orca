import type { KeybindingOverrides } from '#shared/keybindings/types'
import { parseActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  activityMirrorRequestFor,
  createOrFocusActivityWindow,
  receiveActivityMirror,
  relayActivityMirrorUpdate
} from '../window/activity-window'
import { senderIs } from '../window/app-window-registry'
import { selectWorkspace } from '../window/ownership/workspace-selection'
import { registerIpcHandlers, type IpcHandleRegistrar } from './lazy-ipc-group'
import type { ACTIVITY_WINDOW_IPC_CHANNELS } from './register-core-handlers/lazy-secondary-ipc-handlers'
import { isFullTrustUIRenderer } from './ui'

export function registerActivityWindowHandlers(
  nativeSettings: NativeSettingsProjection,
  getKeybindings: (() => KeybindingOverrides | undefined) | undefined,
  ipc: IpcHandleRegistrar<(typeof ACTIVITY_WINDOW_IPC_CHANNELS)[number]>
): void {
  registerIpcHandlers(ipc, {
    'activityWindow:open': (event): void => {
      if (isFullTrustUIRenderer(event.sender)) {
        createOrFocusActivityWindow(nativeSettings, getKeybindings)
      }
    },
    'activityWindow:openAgent': async (event, raw: unknown): Promise<boolean> => {
      const target = senderIs(event.sender, 'activity') ? parseActivityAgentTarget(raw) : null
      if (!target) {
        return false
      }
      return selectWorkspace(workspaceIdentityOf(target.executionHostId, target.worktreeId), {
        focus: true,
        ownerTabId: target.tabId,
        deliver: (owner) => owner.webContents.send('activityWindow:agentOpened', target)
      })
    },
    'activityWindow:receiveMirror': (event): void => receiveActivityMirror(event.sender),
    'activityWindow:mirrorRequest': (event) => activityMirrorRequestFor(event.sender),
    'activityWindow:publishMirror': (event, update: unknown): void =>
      relayActivityMirrorUpdate(event.sender, update)
  })
}
