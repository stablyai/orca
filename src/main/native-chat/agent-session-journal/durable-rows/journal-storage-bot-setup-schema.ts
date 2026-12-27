import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const text = lazyZodSchema(() => z.string().optional())

/** Setup card notes that ride on a bot chat status line. */
export const storedBotSetupNotes = {
  googleSetup: lazyZodSchema(() =>
    z
      .object({
        botId: z.string(),
        runId: z.string(),
        card: z.string(),
        step: text,
        copy: z.number().optional()
      })
      .optional()
  ),
  composioSetup: lazyZodSchema(() =>
    z
      .object({
        botId: z.string(),
        card: z.string(),
        app: z.object({ slug: z.string(), name: z.string() }).optional(),
        hookId: z.string().optional(),
        trigger: z
          .object({ slug: z.string(), name: z.string(), config: z.string().optional() })
          .optional(),
        reason: z.string().optional(),
        step: z.object({ index: z.number(), total: z.number() }).optional()
      })
      .optional()
  )
}
