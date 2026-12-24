export type AgentChatFocusTarget = {
  worktreeId: string
  sessionId: string
  tabId: string
  messageId?: string
  /** Remaining focus/scroll budget in ms propagated from main so renderer scroll waiting finishes
   *  before main's IPC deadline. */
  timeoutMs?: number
}

export type AgentChatFocusRequest = AgentChatFocusTarget & { requestId: string }

export type AgentChatFocusReply = {
  requestId: string
  focused: boolean
  scrolledToMessage: boolean
  /** Set when the answering window discovers another window owns the chat tab; main relays the
   *  full focus request (including `messageId`) to that owner window and awaits its confirmation. */
  delegateToWindowKey?: string
  delegateTabId?: string
}
