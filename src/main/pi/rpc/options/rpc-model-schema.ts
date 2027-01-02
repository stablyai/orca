import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

export const piRpcModelSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string(),
    provider: z.string(),
    name: z.string().optional(),
    contextWindow: z.number().nonnegative().optional(),
    reasoning: z.boolean().optional(),
    input: z.array(z.string()).optional(),
    lab: z.string().optional(),
    // Pi names plan or payg; a pool it adds later must not fail the whole listing.
    creditPool: z.string().optional(),
    providers: z.array(z.looseObject({ name: z.string().optional() })).optional()
  })
)
export type PiRpcModel = z.infer<typeof piRpcModelSchema>
