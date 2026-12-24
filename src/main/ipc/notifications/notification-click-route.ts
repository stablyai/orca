import type { BrowserWindow } from 'electron'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import { botItemUidOfPaneKey } from '../../../shared/bots/bot-notification-pane-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { BotItemNoticeTarget } from '../../../shared/bots/bot-item-notice-target'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { quitTeardownStartGate } from '../../startup/quit/quit-teardown-start-gate'
import { selectWorkspace } from '../../window/ownership/workspace-selection'
import type { BotOpenRequest } from '../../../shared/window-ownership/bot-open-request'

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

/** An item ask's banner: the item in its bot's panel, on the server it lives on. */
export function resolveBotItemNoticeClickRoute(
  worktreeId: string | undefined,
  paneKey: string | undefined,
  executionHost: string | undefined
): BotItemNoticeTarget | null {
  const itemUid = botItemUidOfPaneKey(paneKey)
  const host = executionHost === undefined ? null : parseExecutionHostId(executionHost)
  if (!worktreeId || !itemUid || (executionHost !== undefined && host?.kind !== 'runtime')) {
    return null
  }
  return { worktreeId, itemUid, ...(host?.kind === 'runtime' ? { executionHost: host.id } : {}) }
}

export function openBotItemNoticeClickRoute(target: BotItemNoticeTarget): void {
  void selectWorkspace(
    workspaceIdentityFor(target.worktreeId, { executionHost: target.executionHost }),
    {
      focus: true,
      deliver: (win) => {
        win.webContents.send('ui:openBotItemNotice', target)
      }
    }
  )
}

/** An owner-notice click opens its chat, or its bot's item or home through the bot-open path. */
export type OwnerNoticeClickTarget =
  | { kind: 'route'; route: NotificationClickRoute }
  | { kind: 'bot'; request: BotOpenRequest }

export function resolveOwnerNoticeClickTarget(notice: {
  worktreeId?: string
  paneKey?: string
  botId?: string
}): OwnerNoticeClickTarget | null {
  const { worktreeId, paneKey, botId } = notice
  const chat = resolveChatNoticeClickRoute(worktreeId, paneKey)
  if (chat) {
    return { kind: 'route', route: chat }
  }
  const itemUid = botItemUidOfPaneKey(paneKey)
  if (!botId || !worktreeId || (paneKey && !itemUid)) {
    return null
  }
  // Owner notices come from this desktop's own runtime, so the bot is a local one. The bot-open
  // path opens its home the way the bot's own page does, never as a plain folder with a terminal.
  return {
    kind: 'bot',
    request: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: worktreeId,
      botId,
      target: itemUid ? { kind: 'item', uid: itemUid } : { kind: 'home' }
    }
  }
}

/** Only notification clicks send this: CLI and agent focus must leave the Dashboard and board open. */
export function dismissWorkspaceOverlaysIn(window: BrowserWindow): void {
  window.webContents.send('ui:dismissWorkspaceOverlays')
}

export async function openNotificationClickRoute(
  route: NotificationClickRoute,
  workspaceIdentity?: WorkspaceIdentity | null
): Promise<void> {
  // A notification can outlive the workspace ownership reader during quit.
  if (quitTeardownStartGate.hasStarted()) {
    return
  }
  const { worktreeId, repoId, paneKey, paneTarget, isChat } = route
  // Route by the tab without revealing it: a tab moved to its own window is drawn there, and afterSelect focuses the notified leaf.
  await selectWorkspace(workspaceIdentity ?? workspaceIdentityFor(worktreeId), {
    focus: true,
    ...(repoId !== null ? { repoId } : {}),
    ...(paneTarget ? { ownerTabId: paneTarget.tabId } : {}),
    afterSelect: (win) => {
      dismissWorkspaceOverlaysIn(win)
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
