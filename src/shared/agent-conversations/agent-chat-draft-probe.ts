/** The window's answer on whether a chat tab holds a composer draft the user has not sent. */
export type ChatDraftVerdict = 'clean' | 'draft' | 'unavailable'

export type ChatDraftProbeRequest = {
  requestId: string
  sessionId: string
  /** Every tab id the chat shows under; a pane-scoped draft is keyed by one of them. */
  tabIds: string[]
}

export type ChatDraftProbeReply =
  | { requestId: string; verdict: ChatDraftVerdict }
  | { requestId: string; error: string }
