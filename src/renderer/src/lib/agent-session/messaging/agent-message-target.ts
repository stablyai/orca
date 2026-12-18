export type AgentMessageTarget =
  | {
      kind: 'terminal'
      tabId: string
      leafId: string
      ptyId?: string | null
      agent?: string | null
    }
  | { kind: 'structured-session'; sessionId: string; agent?: string; tabId?: string }
