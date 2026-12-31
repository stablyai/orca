import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { MAX_COMPACTION_SUMMARY_LENGTH } from '../conversation-context/agent-session-compaction'

export const AgentSessionChangeOriginSchema = lazyZodSchema(() => {
  const id = z.string().min(1).max(256)
  return z.object({
    at: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    via: z.enum(['composer', 'settings', 'cli']).optional(),
    by: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('bot'), botId: id, sessionId: id.optional() }),
        z.object({ kind: z.literal('session'), sessionId: id }),
        z.object({ kind: z.literal('device'), deviceId: id })
      ])
      .optional()
  })
})

export const AgentJournalHarnessSwitchSchema = lazyZodSchema(() => {
  const model = z.string().min(1).max(512).optional()
  return z.object({
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    fromModel: model,
    toModel: model,
    fromModelLabel: model,
    toModelLabel: model,
    changedBy: AgentSessionChangeOriginSchema.optional()
  })
})

/** The context sizes a compaction row reports, when its provider reported them. */
export const AgentJournalCompactionTokensSchema = lazyZodSchema(() =>
  z.object({
    evidence: z
      .object({
        provider: z.string().max(128).optional(),
        model: z.string().max(128).optional(),
        trigger: z.enum(['auto', 'manual']).optional(),
        firstKeptId: z.string().max(128).optional(),
        measurement: z.enum(['boundary', 'usage', 'estimated']).optional()
      })
      .optional(),
    tokensBefore: z.number().int().positive().optional(),
    tokensAfter: z.number().int().positive().optional(),
    summary: z.string().max(MAX_COMPACTION_SUMMARY_LENGTH).optional(),
    summaryTruncated: z.literal(true).optional(),
    idle: z.literal(true).optional()
  })
)
