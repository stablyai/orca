export type ChatCloseSkipReason =
  | 'already_closed'
  | 'ambiguous_pane'
  | 'caller'
  | 'changed'
  | 'close_failed'
  | 'draft'
  | 'foreign_bot'
  | 'focused'
  | 'home'
  | 'kept_open'
  | 'not_done'
  | 'paired_client'
  | 'pinned'
  | 'provider_running'
  | 'too_recent'
  | 'unverified'
  | 'user_opened'

export type BotChatCloseResult = {
  sessionId: string
  paneId: string | null
  reason: ChatCloseSkipReason | 'candidate' | 'closed'
}

export type AgentCloseResult = {
  candidates: number
  closed: number
  skipped: number
  skippedByReason: Partial<Record<ChatCloseSkipReason, number>>
}
