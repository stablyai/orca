import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { targetBotChatLatest } from '@/lib/agent-session/open/bot-link-item-target'
import { callBotRpc } from '@/lib/bot-hosts'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { revealWorkerPane } from '@/lib/open-orchestration-worker'
import { useAppStore } from '@/store'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openAgentSessionHistoryModal } from '../right-sidebar/ai-vault/panel/agent-session-history-modal'
import { openBotAutomation } from './bot-automation-open'
import { openWorkspaceHomeChatRow, resolveWorkspaceAction } from './workspace-agent-target'

/** Opening a chat without a tab reveals it, which marks its thread seen; activating its open tab here
 *  doesn't, so this says so. An older host has no such method and keeps the thread new. */
async function markSeen(bot: Bot, sessionIds: string[]): Promise<void> {
  if (sessionIds.length > 0) {
    await callBotRpc(bot, 'bots.chats.seen', { sessionIds }).catch(() => undefined)
  }
}

/** The chat's tab when it is the one on screen, where activating it again would change nothing. */
function shownChatTab(workspaceId: string, sessionId: string): { id: string } | null {
  const state = useAppStore.getState()
  if (state.activeView !== 'terminal' || state.activeWorktreeId !== workspaceId) {
    return null
  }
  const tab = selectFocusedChatTab(state, workspaceId)
  return tab?.entityId === sessionId ? tab : null
}

/** Opens one of the agent's chats as a focused tab in `workspaceId` (defaulting to the agent's Home).
 *  The chat already on screen goes to its newest output, its composer focused with the usual glow. */
export function openBotSession(bot: Bot, sessionId: string, workspaceId?: string): void {
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  const shown = shownChatTab(resolved.workspaceId, sessionId)
  if (shown) {
    cancelPendingBotThreadOpen()
    targetBotChatLatest(sessionId)
    requestNativeChatComposerFocus(shown.id, { revealDraft: true })
    return
  }
  if (!resolved.target) {
    return
  }
  void activateAiVaultStructuredSession(
    { structuredSession: { sessionId, workspaceId: resolved.workspaceId } },
    undefined,
    resolved.activationTarget
  ).then((opened) =>
    opened && resolved.isOwnWorkspace ? markSeen(resolved.agent, [sessionId]) : undefined
  )
}

/** Opens a chat row from the Chats panel inside `workspaceId` (defaulting to the agent's Home). */
export function openWorkspaceChatRow(bot: Bot, chat: BotChatTreeChat, workspaceId?: string): void {
  const { run } = chat
  if (run) {
    // A terminal run has no chat: its terminal is what opens, else its run record.
    const host = parseExecutionHostId(bot.hostId)
    if (run.worktreeId && run.paneKey) {
      revealWorkerPane(run.worktreeId, run.paneKey, host?.kind === 'runtime' ? host.id : undefined)
    } else {
      openBotAutomation(bot.hostId, run.automationId, run.runId)
    }
    return
  }
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  if (chat.closed) {
    openAgentSessionHistoryModal({
      workspace: { worktreeId: resolved.workspaceId },
      chatTabId: structuredAgentSessionTabId(chat.chatId),
      initialQuery: '',
      alongside: true
    })
  } else if (chat.origin === 'home') {
    void openWorkspaceHomeChatRow(resolved.agent, chat.chatId, resolved.workspaceId)
  } else {
    openBotSession(resolved.agent, chat.chatId, resolved.workspaceId)
  }
}
