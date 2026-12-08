import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const FootnoteReferenceSchema = lazyZodSchema(() =>
  z.object({
    footnoteId: z.string().optional(),
    footnoteNumber: z.string().optional(),
    suggestedInsertionIds: z.array(z.string()).optional(),
    suggestedDeletionIds: z.array(z.string()).optional()
  })
)

export type FootnoteReference = z.infer<typeof FootnoteReferenceSchema>
