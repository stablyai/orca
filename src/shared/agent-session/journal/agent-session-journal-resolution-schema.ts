import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { AgentJournalResolution } from './agent-session-journal-types'

/** Apart from agent-session-journal-schemas.ts so refusal readers never build every row schema. */
export const AgentJournalResolutionSchema = lazyZodSchema(() =>
  z.object({
    state: z.string().min(1),
    selectedOptionId: z.string().nullable(),
    answers: z
      .array(
        z.object({
          questionId: z.string(),
          optionIds: z.array(z.string()),
          other: z.string().optional(),
          attachments: z.array(z.string()).optional()
        })
      )
      .optional(),
    feedback: z.string().optional(),
    resolvedBy: z.string().nullable(),
    resolvedByDevice: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('current') }),
        z.object({ kind: z.literal('named'), name: z.string() })
      ])
      .optional(),
    resolvedAt: z.number().nullable(),
    // Open like `state`: a cause a newer host writes must not turn the row malformed.
    cancelCause: z.string().min(1).optional(),
    delivered: z.boolean().optional()
  })
)

export function isAgentJournalResolution(value: unknown): value is AgentJournalResolution {
  return AgentJournalResolutionSchema.safeParse(value).success
}
