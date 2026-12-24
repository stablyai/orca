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
}
