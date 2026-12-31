// The records inside a package beside the home, chats and rows, as they are written and read back.
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { BotMoveLeftoverSchema } from '#shared/bots/moving/bot-move'

export const BotMoveRecordSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    avatarUpload: z.boolean(),
    leftovers: z.array(BotMoveLeftoverSchema)
  })
)

/** Mail that waited for the bot when its move started. */
export const BotMoveHeldMailSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      handle: z.string(),
      id: z.string(),
      from: z.string(),
      subject: z.string(),
      body: z.string(),
      type: z.string(),
      at: z.string()
    })
  )
)
export type BotMoveHeldMail = z.infer<typeof BotMoveHeldMailSchema>

export const BotMoveRowsSchema = lazyZodSchema(() => z.array(z.record(z.string(), z.unknown())))
export const BotMoveItemRowsSchema = lazyZodSchema(() =>
  z.object({ items: BotMoveRowsSchema, links: BotMoveRowsSchema, events: BotMoveRowsSchema })
)
