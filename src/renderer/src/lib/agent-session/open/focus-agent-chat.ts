import type { AgentChatFocusTarget } from '../../../../../shared/agent-conversations/agent-chat-focus-target'
import { findTabByIdOrChatAlias } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  isTabOwnedByThisWindow,
  selectInOwnerWindow,
  workspaceRefForRenderer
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

/** Switches to the chat's workspace, focuses its native chat tab (opening it if closed), and
 *  optionally scrolls to and highlights `messageId`. */
export async function focusAgentChat(
  target: AgentChatFocusTarget
): Promise<{ focused: boolean; scrolledToMessage: boolean }> {
  const pendingScroll = target.messageId
    ? requestAgentChatMessageFocus(target.sessionId, target.messageId)
    : null

  const state = useAppStore.getState()
  const openTab =
    findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
      workspaceId: target.worktreeId,
      sessionId: target.sessionId
    }) ?? findTabByIdOrChatAlias(state.unifiedTabsByWorktree[target.worktreeId], target.tabId)

  let focused = false
  if (openTab && openTab.contentType === 'agent-session') {
    const hostId =
      structuredAgentSessionOwnerForTab(state, openTab) ??
      findKnownWorktreeById(state, target.worktreeId)?.hostId
    if (
      !isTabOwnedByThisWindow(target.worktreeId, openTab.id, hostId) &&
      selectInOwnerWindow(workspaceRefForRenderer(target.worktreeId, hostId), openTab.id)
    ) {
      pendingScroll?.cancel()
      return { focused: true, scrolledToMessage: false }
    }
    const activated = activateAndRevealWorkspace(
      target.worktreeId,
      hostId ? { executionHostId: hostId } : undefined
    )
    if (activated !== false) {
      focused = activateStructuredAgentSessionTab({
        worktreeId: target.worktreeId,
        tabId: openTab.id,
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
