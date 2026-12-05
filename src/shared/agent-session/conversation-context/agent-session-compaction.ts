import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseAgentJournalItemKey } from '../journal/agent-session-journal-item-key'
import { spelledProviderTimelineItemKey } from '../journal/provider-timeline-item-key'

export const AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION = 'compaction-skipped'

// `idle`: Orca compacted the chat on its own, before the agent's prompt cache expired.
export const AgentSessionCompactionFactsSchema = lazyZodSchema(() =>
  z.object({ idle: z.literal(true).optional() })
)
export const AgentJournalMessageCommandSchema = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1),
    instructions: z.string().min(1).optional(),
    idle: z.literal(true).optional()
  })
)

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
