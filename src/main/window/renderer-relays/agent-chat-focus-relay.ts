import { app, type BrowserWindow } from 'electron'

import type {
  AgentChatFocusReply,
  AgentChatFocusTarget
} from '../../../shared/agent-conversations/agent-chat-focus-target'
import { focusExistingMainWindow } from '../activation/focus-existing-window'
import { requestRendererReply } from './renderer-reply-request'

const AGENT_CHAT_FOCUS_TIMEOUT_MS = 10_000

/** Focuses a native chat tab in the window (and optionally scrolls to a message), then raises the window. */
export async function focusAgentChatInWindow(
  mainWindow: BrowserWindow | null,
  target: AgentChatFocusTarget
): Promise<{ focused: boolean; scrolledToMessage: boolean }> {
  if (!mainWindow) {
    return { focused: false, scrolledToMessage: false }
  }
  const reply = await requestRendererReply<AgentChatFocusReply>(mainWindow, {
    requestChannel: 'ui:focusAgentChat',
    replyChannel: 'ui:agentChatFocusReply',
    payload: target,
    timeoutMs: AGENT_CHAT_FOCUS_TIMEOUT_MS,
    timeoutError: 'agent_chat_focus_timeout'
  })
  const focused = reply.focused === true
  if (focused) {
    focusExistingMainWindow({
      app,
      getWindow: () => mainWindow,
      // Reveal only the answering window; never construct a replacement.
      canOpenWindow: () => false,
      openWindow: () => mainWindow
    })
  }
  return {
    focused,
    scrolledToMessage: focused && reply.scrolledToMessage === true
  }
}

export function agentChatFocusWindowNotifier(targets: {
  resolveWindowForWorktreeTab: (worktreeId: string, tabId: string) => BrowserWindow | null
}) {
  return {
    focusAgentChat: (target: AgentChatFocusTarget) =>
      focusAgentChatInWindow(
        targets.resolveWindowForWorktreeTab(target.worktreeId, target.tabId),
        target
      )
  }
}
