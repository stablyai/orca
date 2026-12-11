import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'

/** A TRAE replay can place its first reply before the user message that opened it. */
export function isTraeRootlessHistoricalTurn(input: {
  userItemId: string
  turnItemId: string
  identity: { agent: string; sessionId: string }
  read: (itemId: string) => AgentJournalRenderItem | null
}): boolean {
  const opener = input.read(input.userItemId)
  const source = opener && parseAgentJournalItemKey(opener.itemId)
  return (
    opener?.itemId === input.userItemId &&
    opener.body.kind === 'message' &&
    opener.body.role === 'user' &&
    opener.turnScope?.kind === 'turn' &&
    opener.turnScope.turnItemId === input.turnItemId &&
    source?.provider === 'legacy' &&
    source.agent === input.identity.agent &&
    source.sessionId === input.identity.sessionId
  )
}
