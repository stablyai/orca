import type { AgentSessionUsageLimit } from './failures/agent-session-usage-limit'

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
  /** The account limit the agent itself is waiting out; it goes on by itself at the reset. */
  usageLimit?: AgentSessionUsageLimit
}

export type AgentSessionTurnActivity = {
  turnId: string
  text: string
  /** Structured provider retry status; older hosts omit it and older clients fall back to `text`. */
  retry?: AgentSessionTurnRetryActivity
}
