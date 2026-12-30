import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseAgentJournalItemKey } from '../journal/agent-session-journal-item-key'
import { spelledProviderTimelineItemKey } from '../journal/provider-timeline-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalStatusItem
} from '../journal/agent-session-journal-types'

export const AGENT_SESSION_COMPACTION_SKIPPED_PRESENTATION = 'compaction-skipped'

export const AgentJournalMessageCommandSchema = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1),
    instructions: z.string().min(1).optional(),
    idle: z.literal(true).optional()
  })
)

/** Context sizes a provider reported around one compaction; either may be missing. */
export type AgentSessionCompactionTokens = {
  tokensBefore?: number
  tokensAfter?: number
  /** Orca compacted the chat while it sat idle, not the person or the agent. */
  idle?: true
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.round(value)
    : undefined
}

/** The compaction row's body, with whatever sizes the provider reported. */
export function agentSessionCompactionRow(before?: unknown, after?: unknown) {
  const tokensBefore = tokenCount(before)
  const tokensAfter = tokenCount(after)
  return {
    kind: 'status' as const,
    text: 'Context compacted',
    presentation: 'compaction' as const,
    ...(tokensBefore === undefined && tokensAfter === undefined
      ? {}
      : {
          compaction: {
            ...(tokensBefore === undefined ? {} : { tokensBefore }),
            ...(tokensAfter === undefined ? {} : { tokensAfter })
          }
        })
  }
}

export function isAgentSessionCompactionRow(
  body: AgentJournalItemBody | undefined
): body is AgentJournalStatusItem {
  return body?.kind === 'status' && body.presentation === 'compaction'
}

/** A saved compaction row keeps the sizes live delivery recorded; history replays carry none. */
export function savedAgentSessionCompactionRow(saved: AgentJournalItemBody | undefined) {
  return isAgentSessionCompactionRow(saved) ? saved : agentSessionCompactionRow()
}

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
