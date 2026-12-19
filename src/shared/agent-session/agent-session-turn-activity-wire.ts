export type AgentSessionTurnRetryKind = 'rate_limited' | 'server_error'

export type AgentSessionTurnRetryActivity = {
  kind: AgentSessionTurnRetryKind
  attempt?: number
  maxAttempts?: number
  /** Host wall-clock epoch ms when the next retry is scheduled; absent when the provider gives no delay. */
  retryAt?: number
  /** Raw provider error message for the hover tooltip. */
  rawMessage?: string
}

export type AgentSessionTurnActivity = {
  turnId: string
  text: string
  outputSample?: { at: number; count: number; attempt: number }
  /** Structured provider retry status; older hosts omit it and older clients fall back to `text`. */
  retry?: AgentSessionTurnRetryActivity
}
