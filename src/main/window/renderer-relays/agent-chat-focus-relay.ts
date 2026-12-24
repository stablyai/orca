import { app, type BrowserWindow } from 'electron'

import type {
  AgentChatFocusReply,
  AgentChatFocusTarget
} from '../../../shared/agent-conversations/agent-chat-focus-target'
import { focusExistingMainWindow } from '../activation/focus-existing-window'
import { requestRendererReply } from './renderer-reply-request'

const AGENT_CHAT_FOCUS_TIMEOUT_MS = 10_000
const REPLY_RESERVE_MS = 500
const MAX_FOCUS_DELEGATION_HOPS = 2

type DelegatedWindowResolver = (windowKey: string, tabId: string) => BrowserWindow | null

export type FocusAgentChatOptions = {
  isStillAllowed?: () => boolean
}

/** Focuses a native chat tab in the window (and optionally scrolls to a message), following
 *  bounded owner-window delegation when ownership changed mid-flight, then raises only the
 *  window that confirmed selection. */
export async function focusAgentChatInWindow(
  mainWindow: BrowserWindow | null,
  target: AgentChatFocusTarget,
  resolveDelegatedWindow?: DelegatedWindowResolver,
  options?: FocusAgentChatOptions
): Promise<{ focused: boolean; scrolledToMessage: boolean }> {
  const isStillAllowed = options?.isStillAllowed
  if (!mainWindow || isStillAllowed?.() === false) {
    return { focused: false, scrolledToMessage: false }
  }
  const deadline = Date.now() + AGENT_CHAT_FOCUS_TIMEOUT_MS
  const visited = new Set<BrowserWindow>()
  let currentWindow: BrowserWindow | null = mainWindow
  let currentTarget: AgentChatFocusTarget = target

  for (let hop = 0; hop <= MAX_FOCUS_DELEGATION_HOPS && currentWindow; hop += 1) {
    if (visited.has(currentWindow) || isStillAllowed?.() === false) {
      return { focused: false, scrolledToMessage: false }
    }
    visited.add(currentWindow)
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      return { focused: false, scrolledToMessage: false }
    }
    const rendererTimeoutMs = Math.max(0, remainingMs - REPLY_RESERVE_MS)
    const reply = await requestRendererReply<AgentChatFocusReply>(currentWindow, {
      requestChannel: 'ui:focusAgentChat',
      replyChannel: 'ui:agentChatFocusReply',
      payload: { ...currentTarget, timeoutMs: rendererTimeoutMs },
      timeoutMs: remainingMs,
      timeoutError: 'agent_chat_focus_timeout'
    })
    if (isStillAllowed?.() === false) {
      return { focused: false, scrolledToMessage: false }
    }
    if (reply.focused === true) {
      const confirmedWindow = currentWindow
      focusExistingMainWindow({
        app,
        getWindow: () => confirmedWindow,
        // Reveal only the confirming window; never construct a replacement.
        canOpenWindow: () => false,
        openWindow: () => confirmedWindow
      })
      return {
        focused: true,
        scrolledToMessage: reply.scrolledToMessage === true
      }
    }
    if (!reply.delegateToWindowKey || !resolveDelegatedWindow) {
      return { focused: false, scrolledToMessage: false }
    }
    const nextTabId = reply.delegateTabId || currentTarget.tabId
    const nextWindow = resolveDelegatedWindow(reply.delegateToWindowKey, nextTabId)
    if (!nextWindow || visited.has(nextWindow)) {
      return { focused: false, scrolledToMessage: false }
    }
    currentWindow = nextWindow
    currentTarget =
      nextTabId === currentTarget.tabId ? currentTarget : { ...currentTarget, tabId: nextTabId }
  }
  return { focused: false, scrolledToMessage: false }
}

export function agentChatFocusWindowNotifier(targets: {
  resolveWindowForWorktreeTab: (worktreeId: string, tabId: string) => BrowserWindow | null
  resolveLiveWindow?: (windowKey: string) => BrowserWindow | null
}) {
  return {
    focusAgentChat: (target: AgentChatFocusTarget, options?: FocusAgentChatOptions) =>
      focusAgentChatInWindow(
        targets.resolveWindowForWorktreeTab(target.worktreeId, target.tabId),
        target,
        (windowKey, tabId) =>
          targets.resolveLiveWindow?.(windowKey) ??
          targets.resolveWindowForWorktreeTab(target.worktreeId, tabId),
        options
      )
  }
}
