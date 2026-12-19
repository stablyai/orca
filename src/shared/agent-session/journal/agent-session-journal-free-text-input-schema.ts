import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Under agent-session-journal-schemas.ts's rules: extend with keys, never tighten. */
export const FreeTextInput = lazyZodSchema(() =>
  z.object({
    allowEmpty: z.boolean().optional(),
    multiline: z.boolean().optional(),
    submitOnEnter: z.literal(true).optional(),
    initialValue: z.string().optional(),
    placeholder: z.string().optional(),
    typedValue: z.literal(true).optional()
  })
)
