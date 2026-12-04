import * as z from 'zod'
import { parseAgentJournalItemKey } from '../journal/agent-session-journal-item-key'
import { spelledProviderTimelineItemKey } from '../journal/provider-timeline-item-key'

export const AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION = 'compaction-skipped'

/** What a compaction row says beyond that it happened. `idle`: Orca compacted the chat while it sat
 *  idle, before the agent's prompt cache expired; nobody sent it. */
export type AgentSessionCompactionFacts = { idle?: true }
export const AgentSessionCompactionFactsSchema = z.object({ idle: z.literal(true).optional() })

/** A conversation command's journal fields; open like the message's other modes. */
export const AgentJournalMessageCommandSchema = z.object({
  name: z.string().min(1),
  instructions: z.string().min(1).optional(),
  idle: z.literal(true).optional()
})

/** Older OMP outcomes carried their meaning in the host's reserved item identity. */
export function isAgentSessionLegacyCompactionResult(itemId: string): boolean {
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider === 'legacy' &&
    identity.agent === 'omp' &&
    spelledProviderTimelineItemKey(identity.recordId)?.startsWith('compaction%3Acompact%3A') ===
      true
  )
}
