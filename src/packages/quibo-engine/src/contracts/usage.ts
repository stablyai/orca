import type { Id, Timestamp } from './records'

/** Why a number is missing. Never stored as 0: nothing spent and not known are different answers. */
export const USAGE_UNKNOWN = [
  /** The host never said which agent session the run used. */
  'no-session',
  /** The session's transcript is not on this machine. */
  'no-transcript',
  /** The transcript holds no API response. */
  'no-usage',
  /** Some or all of the transcript could not be read. */
  'unreadable',
  /** Only Claude's transcripts are read. */
  'other-agent',
  /** Tokens are known, the model's price is not. */
  'no-price'
] as const
export type UsageUnknown = (typeof USAGE_UNKNOWN)[number]

export type UsageTokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** One model's part of a session. A null model is the part nobody could read. */
export type ModelUsage = {
  model: string | null
  tokens: UsageTokens | null
  costUsd: number | null
  unknown: UsageUnknown | null
}

/** Counts, ids and times only: never prompts, replies or file contents. */
export type SessionUsage = {
  runner: string
  agent: string
  agentSessionId: string | null
  startedAt: Timestamp | null
  endedAt: Timestamp | null
  models: ModelUsage[]
}

/** The run a session belongs to. */
export type RunUsage = SessionUsage & { claimNumber: number; step: string; round?: number }

export type UsageGrouping = 'ticket' | 'model' | 'agent' | 'week'

/** Times are compared with when the session ended; `to` is exclusive. */
export type UsageQuery = { by: UsageGrouping; ticketId?: Id; from?: Timestamp; to?: Timestamp }

export type UsageTotal = {
  /** Ticket id, model, agent, or the week's Monday in UTC (YYYY-MM-DD). Null for an unknown model. */
  key: string | null
  sessions: number
  /** Sessions whose tokens or cost are missing, in whole or in part: the totals leave that out. */
  unknownSessions: number
  /** Null when no session in the group has a known value. */
  tokens: UsageTokens | null
  cost: number | null
}

export type UsageTotals = { currency: 'USD'; by: UsageGrouping; totals: UsageTotal[] }
