// Key failure rows by start identity so readers never match by prose.

import { parseAgentJournalItemKey } from '../journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../journal/agent-session-journal-identity'

export const START_FAILURE_ROW_PREFIX = 'start-failure:'

export function structuredAgentSessionStartFailureRowIdentity(
  startKey: string
): Extract<AgentJournalItemIdentity, { provider: 'orca' }> {
  return { provider: 'orca', clientMessageId: `${START_FAILURE_ROW_PREFIX}${startKey}` }
}

export function isStructuredAgentSessionStartFailureRow(itemId: string): boolean {
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider === 'orca' && identity.clientMessageId.startsWith(START_FAILURE_ROW_PREFIX)
  )
}
