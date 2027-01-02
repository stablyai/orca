import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'

/** Another epoch counts as later: rewinds re-mint the journal, and only edges are live news. */
export function isLaterCursor(candidate: AgentJournalCursor, current: AgentJournalCursor): boolean {
  return candidate.epoch !== current.epoch || candidate.sequence > current.sequence
}
