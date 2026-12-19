import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import {
  botGroupIdOfRoomPaneKey,
  botItemUidOfPaneKey
} from '../../../shared/bots/bot-notification-pane-keys'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { selectWorkspace } from '../../window/ownership/workspace-selection'

export type NotificationClickRoute = {
  worktreeId: string
  repoId: string | null
  paneKey: string | undefined
  paneTarget: ReturnType<typeof parsePaneKey>
  botItemUid: string | null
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
  const botItemUid = botItemUidOfPaneKey(paneKey)
  const isBotGroupRoom = botGroupIdOfRoomPaneKey(paneKey) !== null
  const paneTarget = paneKey && !botItemUid && !isBotGroupRoom ? parsePaneKey(paneKey) : null
  // Repo-less folder/floating workspaces still bind clicks through their workspace or pane target.
  const repoId = worktreeId.includes('::') ? getRepoIdFromWorktreeId(worktreeId) : null
  const isFolderOrFloating =
    parseWorkspaceKey(worktreeId)?.type === 'folder' || isFloatingWorkspaceId(worktreeId)
  if (repoId === null && !isFolderOrFloating && !paneTarget) {
    return null
  }
  return { worktreeId, repoId, paneKey, paneTarget, botItemUid, isChat }
}

/** Route owner notices for bot chats, bot items, group rooms, and home-only alerts. */
export function resolveOwnerNoticeClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined
): NotificationClickRoute | null {
  if (!worktreeId) {
    return null
  }
  if (paneKey && chatPaneKeySessionId(paneKey)) {
    return resolveNotificationClickRoute(worktreeId, paneKey, true)
  }
  if (paneKey && botItemUidOfPaneKey(paneKey)) {
    return resolveNotificationClickRoute(worktreeId, paneKey, false)
  }
  if (!paneKey || botGroupIdOfRoomPaneKey(paneKey) !== null) {
    return resolveNotificationClickRoute(worktreeId, paneKey, false)
  }
  return null
}

export async function openNotificationClickRoute(
  route: NotificationClickRoute,
  workspaceIdentity?: WorkspaceIdentity | null
): Promise<void> {
  const { worktreeId, repoId, paneKey, paneTarget, botItemUid, isChat } = route
  const targetWorkspace = workspaceIdentity ?? workspaceIdentityFor(worktreeId)
  const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(targetWorkspace)
  // Opening a bot's home for a chat, item, or home-only notice must not seed a bare shell terminal.
  const providesInitialSurface =
    isChat ||
    botItemUid !== null ||
    (!paneTarget && parseWorkspaceKey(worktreeId)?.type === 'folder')
  // Route by the tab without revealing it: a tab moved to its own window is drawn there, and afterSelect focuses the notified leaf.
  await selectWorkspace(targetWorkspace, {
    focus: true,
    ...(repoId !== null ? { repoId } : {}),
    ...(paneTarget ? { ownerTabId: paneTarget.tabId } : {}),
    ...(providesInitialSurface ? { providesInitialSurface: true } : {}),
    afterSelect: (win) => {
      if (botItemUid && paneKey) {
        win.webContents.send('ui:focusEditorTab', {
          tabId: '',
          worktreeId,
          paneKey,
          userInitiated: true,
          ...(executionHostId ? { executionHostId } : {})
        })
        return
      }
      if (!paneTarget) {
        return
      }
      if (isChat) {
        win.webContents.send('ui:focusEditorTab', {
          tabId: paneTarget.tabId,
          worktreeId,
          paneKey,
          userInitiated: true,
          ...(executionHostId ? { executionHostId } : {})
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
