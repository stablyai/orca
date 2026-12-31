import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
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

type CompactionEvidence = {
  provider?: string
  model?: string
  trigger?: 'auto' | 'manual'
  firstKeptId?: string
  measurement?: 'boundary' | 'usage' | 'estimated'
}

/** A single completed transition. Never fill it from the chat's current usage. */
export type AgentSessionCompactionTokens = {
  evidence?: CompactionEvidence
  tokensBefore?: number
  tokensAfter?: number
  summary?: string
  summaryTruncated?: true
  /** Orca compacted the chat while it sat idle, not the person or the agent. */
  idle?: true
}

export const MAX_COMPACTION_SUMMARY_LENGTH = 64 * 1024

export function compactionSummary(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined
  }
  return value.length > MAX_COMPACTION_SUMMARY_LENGTH
    ? {
        summary: sliceAtCodeUnitLimit(value, MAX_COMPACTION_SUMMARY_LENGTH),
        summaryTruncated: true as const
      }
    : { summary: value }
}

export function compactionIdentifier(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,128}$/.test(value) ? value : undefined
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && value >= 1 && Number.isSafeInteger(Math.round(value))
    ? Math.round(value)
    : undefined
}

/** The compaction row's body, with whatever sizes the provider reported. */
export function agentSessionCompactionRow(
  before?: unknown,
  after?: unknown,
  summary?: unknown,
  evidence?: CompactionEvidence
) {
  const tokensBefore = tokenCount(before)
  const tokensAfter = tokenCount(after)
  const content = compactionSummary(summary)
  return {
    kind: 'status' as const,
    text: 'Context compacted',
    presentation: 'compaction' as const,
    ...(tokensBefore === undefined && tokensAfter === undefined && !content && !evidence
      ? {}
      : {
          compaction: {
            ...(evidence ? { evidence } : {}),
            ...content,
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

// Multiple reports for one journal identity can arrive with or without their summary.
export function preserveCompactionSummary(
  next: AgentJournalItemBody,
  previous?: AgentJournalItemBody
): AgentJournalItemBody {
  if (
    !isAgentSessionCompactionRow(next) ||
    next.compaction?.summary ||
    !isAgentSessionCompactionRow(previous) ||
    !previous.compaction?.summary
  ) {
    return next
  }
  const { summary, summaryTruncated } = previous.compaction
  return {
    ...next,
    compaction: { ...next.compaction, summary, ...(summaryTruncated ? { summaryTruncated } : {}) }
  }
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
