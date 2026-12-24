import type { AgentChatFocusTarget } from '../../../../../shared/agent-conversations/agent-chat-focus-target'
import { findTabByIdOrChatAlias } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  currentWindowKey,
  ownerWindowKeyOfAgentSession,
  ownerWindowKeyOfTab
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab
} from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { requestAgentChatMessageFocus } from '@/lib/agent-session/open/agent-chat-message-focus-target'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'

export type FocusAgentChatResult = {
  focused: boolean
  scrolledToMessage: boolean
  delegateToWindowKey?: string
  delegateTabId?: string
}

/** Switches to the chat's workspace, focuses its native chat tab (opening it if closed), and
 *  optionally scrolls to and highlights `messageId`. When another window owns the chat, reports
 *  that owner back to main instead of firing a one-way cross-window select. */
export async function focusAgentChat(target: AgentChatFocusTarget): Promise<FocusAgentChatResult> {
  const state = useAppStore.getState()
  const openTab =
    findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
      workspaceId: target.worktreeId,
      sessionId: target.sessionId
    }) ?? findTabByIdOrChatAlias(state.unifiedTabsByWorktree[target.worktreeId], target.tabId)

  const openChatTab = openTab && openTab.contentType === 'agent-session' ? openTab : null
  const hostId =
    (openChatTab ? structuredAgentSessionOwnerForTab(state, openChatTab) : undefined) ??
    findKnownWorktreeById(state, target.worktreeId)?.hostId
  const ownerWindowKey = openChatTab
    ? ownerWindowKeyOfTab(target.worktreeId, openChatTab.id, hostId)
    : ownerWindowKeyOfAgentSession(target.worktreeId, target.sessionId, hostId)
  if (ownerWindowKey !== currentWindowKey()) {
    return {
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: ownerWindowKey,
      ...(openChatTab ? { delegateTabId: openChatTab.id } : {})
    }
  }

  const pendingScroll = target.messageId
    ? requestAgentChatMessageFocus(target.sessionId, target.messageId)
    : null

  let focused = false
  if (openChatTab) {
    const activated = activateAndRevealWorkspace(
      target.worktreeId,
      hostId ? { executionHostId: hostId } : undefined
    )
    if (activated !== false) {
      focused = activateStructuredAgentSessionTab({
        worktreeId: target.worktreeId,
        tabId: openChatTab.id,
        sessionId: target.sessionId,
        flashPane: true
      })
    }
  } else {
    focused = await activateAiVaultStructuredSession({
      structuredSession: { workspaceId: target.worktreeId, sessionId: target.sessionId }
    })
  }

  if (!focused) {
    pendingScroll?.cancel()
    return { focused: false, scrolledToMessage: false }
  }
  if (!pendingScroll) {
    return { focused: true, scrolledToMessage: false }
  }
  const scrolledToMessage = await pendingScroll.promise
  return { focused: true, scrolledToMessage }
}
