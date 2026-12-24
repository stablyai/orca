import type { AgentChatFocusTarget } from '../../../../../shared/agent-conversations/agent-chat-focus-target'
import { findTabByIdOrChatAlias } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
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
import {
  DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS,
  requestAgentChatMessageFocus
} from '@/lib/agent-session/open/agent-chat-message-focus-target'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'

export type FocusAgentChatResult = {
  focused: boolean
  scrolledToMessage: boolean
  delegateToWindowKey?: string
  delegateTabId?: string
}

function resolveMessageScrollTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined) {
    return DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS
  }
  return Math.min(DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS, Math.max(0, timeoutMs))
}

function isTargetAgentChatFocused(
  target: AgentChatFocusTarget,
  hostId: string | undefined
): boolean {
  const state = useAppStore.getState()
  if (selectWorktreeCreationSurfaceShown(state)) {
    return false
  }
  const frontTab = selectFrontTab(state)
  if (
    !frontTab ||
    frontTab.worktreeId !== target.worktreeId ||
    frontTab.contentType !== 'agent-session' ||
    frontTab.entityId !== target.sessionId
  ) {
    return false
  }
  return !hostId || structuredAgentSessionOwnerForTab(state, frontTab) === hostId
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

  const scrollTimeoutMs = resolveMessageScrollTimeoutMs(target.timeoutMs)
  const pendingScroll =
    target.messageId && scrollTimeoutMs > 0
      ? requestAgentChatMessageFocus(target.sessionId, target.messageId, scrollTimeoutMs)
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
  if (!isTargetAgentChatFocused(target, hostId)) {
    return { focused: false, scrolledToMessage: false }
  }
  return { focused: true, scrolledToMessage }
}
