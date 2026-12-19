import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  resolveChatNoticeClickRoute,
  resolveNotificationClickRoute,
  type NotificationClickRoute
} from '../../../shared/notifications/notification-click-route'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { selectWorkspace } from '../../window/ownership/workspace-selection'

export { resolveChatNoticeClickRoute, resolveNotificationClickRoute }
export type { NotificationClickRoute }

export async function openNotificationClickRoute(
  route: NotificationClickRoute,
  workspaceIdentity?: WorkspaceIdentity | null
): Promise<void> {
  const { worktreeId, repoId, paneKey, paneTarget, isChat } = route
  // Route by the tab without revealing it: a tab moved to its own window is drawn there, and afterSelect focuses the notified leaf.
  await selectWorkspace(workspaceIdentity ?? workspaceIdentityFor(worktreeId), {
    focus: true,
    ...(repoId !== null ? { repoId } : {}),
    ...(paneTarget ? { ownerTabId: paneTarget.tabId } : {}),
    afterSelect: (win) => {
      if (!paneTarget) {
        return
      }
      if (isChat) {
        win.webContents.send('ui:focusEditorTab', {
          tabId: paneTarget.tabId,
          worktreeId,
          paneKey,
          userInitiated: true
        })
        return
      }
      // Stable leaf IDs select the exact split pane.
      win.webContents.send('ui:focusTerminal', {
        tabId: paneTarget.tabId,
        worktreeId,
        leafId: paneTarget.leafId,
        ackPaneKeyOnSuccess: paneKey,
        flashFocusedPane: true,
        scrollToBottomIfOutputSinceLastView: true
      })
    }
  })
}
