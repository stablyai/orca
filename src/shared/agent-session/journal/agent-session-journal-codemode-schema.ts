import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const CodemodeNestedCallSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().optional(),
    name: z.string(),
    args: z.unknown().optional(),
    status: z.string(),
    durationMs: z.number().finite().nonnegative().optional(),
    error: z.string().optional(),
    cost: z.number().finite().nonnegative().optional()
  })
)

export const CodemodeMetadataSchema = lazyZodSchema(() =>
  z.looseObject({
    calls: z.array(CodemodeNestedCallSchema),
    complete: z.boolean().optional(),
    fullOutputPath: z.string().optional(),
    durationMs: z.number().finite().nonnegative().optional()
  })
)
