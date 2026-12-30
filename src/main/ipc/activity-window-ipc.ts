import type { KeybindingOverrides } from '#shared/keybindings/types'
import { parseActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createOrFocusActivityWindow } from '../window/activity-window'
import { senderIs } from '../window/app-window-registry'
import { deliverActivityAgentOpen } from '../window/ownership/activity-agent-open-delivery'
import { selectWorkspace } from '../window/ownership/workspace-selection'
import { registerIpcHandlers, type IpcHandleRegistrar } from './lazy-ipc-group'
import type { ACTIVITY_WINDOW_IPC_CHANNELS } from './register-core-handlers/lazy-secondary-ipc-handlers'
import { isFullTrustUIRenderer } from './ui'

let lastAgentOpen = 0
let lastDeliveredAgentOpen = 0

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
      // A click waiting for a reopened owner to load must not replace a newer one already delivered.
      const click = ++lastAgentOpen
      return selectWorkspace(workspaceIdentityOf(target.executionHostId, target.worktreeId), {
        focus: true,
        ownerTabId: target.tabId,
        deliver: (owner) => {
          if (click > lastDeliveredAgentOpen) {
            lastDeliveredAgentOpen = click
            deliverActivityAgentOpen(owner, target)
          }
        }
      })
    }
  })
}
