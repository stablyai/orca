import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { activateStructuredAgentSessionById } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { targetBotChatLatest } from '@/lib/agent-session/open/bot-link-item-target'
import { callBotRpc } from '@/lib/bot-hosts'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { useAppStore } from '@/store'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import type { Bot } from '../../../../shared/bot-types'
import {
  resolveWorkspaceAgentForAction,
  resolveWorkspaceAgentRpcTarget
} from './workspace-agent-resolution'

function activate(workspaceId: string, sessionId: string): Promise<boolean> {
  return activateAiVaultStructuredSession({
    structuredSession: { sessionId, workspaceId }
  })
}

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
  const resolved = resolveWorkspaceAgentForAction(bot, workspaceId)
  const shown = shownChatTab(resolved.workspaceId, sessionId)
  if (shown) {
    cancelPendingBotThreadOpen()
    targetBotChatLatest(sessionId)
    requestNativeChatComposerFocus(shown.id, { revealDraft: true })
    return
  }
  if (resolved.teammateWorkspace !== null) {
    const target = resolveWorkspaceAgentRpcTarget(resolved)
    if (
      activateStructuredAgentSessionById({
        worktreeId: resolved.workspaceId,
        sessionId,
        target: target ?? undefined,
        notifyOwner: target !== null
      })
    ) {
      return
    }
    if (!target) {
      return
    }
    void activateAiVaultStructuredSession(
      { structuredSession: { sessionId, workspaceId: resolved.workspaceId } },
      undefined,
      target
    )
    return
  }
  void activate(resolved.workspaceId, sessionId).then((opened) =>
    opened ? markSeen(resolved.agent, [sessionId]) : undefined
  )
}
