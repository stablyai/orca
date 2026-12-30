export type AgentSessionTurnRetryKind =
  | 'rate_limited'
  | 'server_error'
  | 'connection_error'
  | 'temporary_error'

export type AgentSessionTurnRetryReason =
  | 'stream_idle_timeout'
  | 'request_timed_out'
  | 'connection_refused'
  | 'connection_closed'
  | 'network_error'

export type AgentSessionTurnRetryActivity = {
  kind: AgentSessionTurnRetryKind
  httpStatus?: number
  attempt?: number
  maxAttempts?: number
  /** Host wall-clock epoch ms when the next retry is scheduled; absent when the provider gives no delay. */
  retryAt?: number
  /** Fixed reason code for localized tooltips; older clients fall back to `rawMessage`. */
  reason?: AgentSessionTurnRetryReason
  /** Raw provider error message (or English fallback) for the hover tooltip. */
  rawMessage?: string
}

export type AgentSessionTurnActivity = {
  turnId: string
  text: string
  /** Structured provider retry status; older hosts omit it and older clients fall back to `text`. */
  retry?: AgentSessionTurnRetryActivity
  /** The agent has sent nothing for `AGENT_SESSION_TURN_SILENCE_MS`, for whatever reason: the
   *  reader knows what runs or waits. Without other activity `text` is empty, which older clients
   *  draw as none. */
  silent?: true
}

export const AGENT_SESSION_TURN_SILENCE_MS = 10 * 60_000
