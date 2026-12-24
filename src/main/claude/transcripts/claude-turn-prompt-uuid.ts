import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'

/** The uuid Claude's transcript gives a turn's own prompt: Orca's sends carry one derived from them. */
export function claudeTurnPromptUuid(
  sessionId: string,
  providerSessionId: string,
  userItemId?: string
): string | null {
  const id = userItemId ? parseAgentJournalItemKey(userItemId) : null
  if (id?.provider === 'claude') {
    return id.sessionId === providerSessionId ? id.uuid : null
  }
  return userItemId && id?.provider === 'orca'
    ? claudePromptUuidForSubmission(sessionId, userItemId)
    : null
}
