import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type OpenCodeChildFactsQuery = { dbPath: string; sessionIds: readonly string[] }

const factsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      sessionId: z.string(),
      model: z.string().optional(),
      effort: z.string().optional(),
      totalTokens: z.number().int().positive().optional()
    })
  )
)

export type OpenCodeChildFacts = z.infer<typeof factsSchema>[number]

export function parseOpenCodeChildFacts(value: unknown): OpenCodeChildFacts[] | null {
  return factsSchema.safeParse(value).data ?? null
}
