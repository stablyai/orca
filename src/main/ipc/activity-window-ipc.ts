import type { KeybindingOverrides } from '#shared/keybindings/types'
import { parseActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createOrFocusActivityWindow } from '../window/activity-window'
import { senderIs } from '../window/app-window-registry'
import { sendToAllFullWindows } from '../window/app-window-routing'
import {
  ACTIVITY_AGENT_OPEN_SUPERSEDED_CHANNEL,
  deliverActivityAgentOpen,
  discardPendingActivityAgentOpens
} from '../window/ownership/activity-agent-open-delivery'
import { selectWorkspace } from '../window/ownership/workspace-selection'
import { registerIpcHandlers, type IpcHandleRegistrar } from './lazy-ipc-group'
import type { ACTIVITY_WINDOW_IPC_CHANNELS } from './register-core-handlers/lazy-secondary-ipc-handlers'
import { isFullTrustUIRenderer } from './ui'

let lastAgentOpen = 0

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
      // Only the newest click focuses and opens: an older one may still be waiting for its owner to load.
      const click = ++lastAgentOpen
      discardPendingActivityAgentOpens()
      // A window already holding an older click while it restores drops it too.
      sendToAllFullWindows(ACTIVITY_AGENT_OPEN_SUPERSEDED_CHANNEL)
      return selectWorkspace(workspaceIdentityOf(target.executionHostId, target.worktreeId), {
        focus: () => click === lastAgentOpen,
        ownerTabId: target.tabId,
        deliver: (owner) => {
          if (click === lastAgentOpen) {
            deliverActivityAgentOpen(owner, target)
          }
        }
      })
    }
  })
}
