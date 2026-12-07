import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AgentJournalHarnessSwitchSchema = lazyZodSchema(() =>
  z.object({
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    toModel: z.string().min(1).optional(),
    anchorSequence: z.number().int().nonnegative().optional()
  })
)

/** The context sizes a compaction row reports, when its provider reported them. */
export const AgentJournalCompactionTokensSchema = lazyZodSchema(() =>
  z.object({
    tokensBefore: z.number().int().positive().optional(),
    tokensAfter: z.number().int().positive().optional(),
    idle: z.literal(true).optional()
  })
)
