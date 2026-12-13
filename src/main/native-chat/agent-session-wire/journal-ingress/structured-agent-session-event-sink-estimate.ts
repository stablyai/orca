import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'

export function estimateStructuredAgentSessionItemBytes(
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody
): number {
  return Buffer.byteLength(JSON.stringify({ identity, body }), 'utf8') + 512
}

export function estimateToolTimingRevisionBytes(
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody
): number {
  // Two finite JSON numbers, their timing keys and punctuation fit within 128 bytes.
  return estimateStructuredAgentSessionItemBytes(identity, body) + 128
}
