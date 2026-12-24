export type AgentChatFocusTarget = {
  worktreeId: string
  sessionId: string
  tabId: string
  messageId?: string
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
