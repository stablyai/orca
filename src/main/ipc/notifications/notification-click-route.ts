import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { selectWorkspace } from '../../window/ownership/workspace-selection'

export type NotificationClickRoute = {
  worktreeId: string
  repoId: string | null
  paneKey: string | undefined
  paneTarget: ReturnType<typeof parsePaneKey>
  /** Structured chat keys have synthetic leaves; reveal their unified tab instead of a nonexistent PTY pane. */
  isChat: boolean
}

/** Where a notification click lands; null when it has nowhere to go. */
export function resolveNotificationClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined,
  isChat: boolean
): NotificationClickRoute | null {
  if (!worktreeId) {
    return null
  }
  const paneTarget = paneKey ? parsePaneKey(paneKey) : null
  // Repo-less folder/floating workspaces still bind clicks through their pane target.
  const repoId = worktreeId.includes('::') ? getRepoIdFromWorktreeId(worktreeId) : null
  if (repoId === null && !paneTarget) {
    return null
  }
  return { worktreeId, repoId, paneKey, paneTarget, isChat }
}

/** Only chat targets: an item's `bot-item:` key also parses as a pane key but names no tab. */
export function resolveChatNoticeClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined
): NotificationClickRoute | null {
  return paneKey && chatPaneKeySessionId(paneKey)
    ? resolveNotificationClickRoute(worktreeId, paneKey, true)
    : null
}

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
