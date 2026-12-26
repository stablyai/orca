import { AGENT_JOURNAL_TOOL_TIMING_BYTES } from '#shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'

export function estimateStructuredAgentSessionItemBytes(
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody
): number {
  const timing = body.kind === 'tool-call' ? AGENT_JOURNAL_TOOL_TIMING_BYTES : 0
  return Buffer.byteLength(JSON.stringify({ identity, body }), 'utf8') + 512 + timing
}
