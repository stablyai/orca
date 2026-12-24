import type { AgentJournalCursor } from './journal/agent-session-journal-identity'

/** Use 40 rows to match mobile's rendered page without visible fill-in. */
export const AGENT_SESSION_HISTORY_DEFAULT_LIMIT = 40
/** Initial desktop chat open window; older history pages in on scroll. */
export const AGENT_SESSION_INITIAL_HISTORY_LIMIT = 75
/** Target turns and own-row cap for host hydration snapshots. */
export const AGENT_SESSION_HYDRATE_TARGET_TURNS = 10
export const AGENT_SESSION_HYDRATE_MAX_OWN_ROWS = 500
export const AGENT_SESSION_HISTORY_MAX_LIMIT = 200

export const AGENT_SESSION_HISTORY_DIRECTIONS = ['tail', 'before', 'after'] as const
/** tail/before read reduced history and survive compaction; after catches up from replayable rows. */
export type AgentSessionHistoryDirection = (typeof AGENT_SESSION_HISTORY_DIRECTIONS)[number]

export type AgentSessionHistoryRequest = {
  sessionId: string
  direction: AgentSessionHistoryDirection
  /** Required for `before` and `after`; ignored for `tail`. */
  cursor?: AgentJournalCursor
  limit?: number
  /** Inclusive lower sequence for a `before` page. The cursor remains exclusive. */
  fromSequence?: number
}
