import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

export const envelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z.record(z.string(), z.unknown()).nullish(),
    errors: z
      .array(
        z.object({
          message: z.string().optional(),
          path: z.array(z.union([z.string(), z.number()])).optional()
        })
      )
      .optional()
  })
)
export type Envelope = z.infer<typeof envelopeSchema>
