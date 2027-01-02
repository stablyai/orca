import * as z from 'zod'

/** This shell says on a computer's list that a deleted bot's chats may still be in an agent. */
export const BRIDGE_BOT_CHATS_LEFT_GRANT = 'botChatsLeft'
export const BRIDGE_BOT_CHATS_LEFT_NOTIFY = 'botChatsLeft'

export const BotChatsLeftSchema = z.object({
  /** Read only from an app page, which serves many computers. */
  hostId: z.string().min(1).max(256),
  message: z.string().min(1).max(1_000)
})
export type BotChatsLeft = z.infer<typeof BotChatsLeftSchema>

export const BRIDGE_BOT_CHATS_LEFT_NOTIFY_FIELDS = {
  type: z.literal('notify'),
  name: z.literal(BRIDGE_BOT_CHATS_LEFT_NOTIFY),
  left: BotChatsLeftSchema
} as const
