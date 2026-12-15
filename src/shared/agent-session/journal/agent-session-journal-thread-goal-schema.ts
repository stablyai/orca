// The journal's thread-goal transition, validated as deeply as the rest of the render model.

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { openDiscriminatedUnion } from './agent-session-journal-open-union'

const ThreadGoal = lazyZodSchema(() =>
  z.object({
    objective: z.string(),
    status: z.string().min(1),
    tokenBudget: z.number().finite().nullable(),
    tokensUsed: z.number().finite(),
    timeUsedSeconds: z.number().finite(),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite()
  })
)

/** Like blocks: an unknown `state` stays admissible, a known one with a broken payload does not. */
export const AgentJournalThreadGoalStateSchema = lazyZodSchema(() =>
  openDiscriminatedUnion(
    z.discriminatedUnion('state', [
      z.object({
        state: z.literal('set'),
        goal: ThreadGoal,
        continues: z.literal(true).optional(),
        continuedAt: z.number().finite().optional()
      }),
      z.object({ state: z.literal('cleared') })
    ])
  )
)
