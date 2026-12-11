// Strict-storage schema for a stored bot-create-offer status note.
import { z } from 'zod'
import { BotLaunchSchema } from '../../../shared/bots/bot-launch'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const text = lazyZodSchema(() => z.string().optional())

export const storedBotCreateOffer = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    offerId: z.string(),
    proposal: z.object({
      name: z.string(),
      purpose: z.string(),
      watches: text,
      does: text,
      reports: text,
      automations: z.array(z.string()).optional(),
      templateId: text,
      mascot: text,
      worktrees: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
      agent: text,
      squadId: text,
      launch: BotLaunchSchema.optional()
    }),
    offeredAt: z.number()
  })
)
