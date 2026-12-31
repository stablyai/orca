// What each `bots.move.peer` action answers, checked on arrival: the other computer may run another
// version of Orca.
import * as z from 'zod'
import { BOT_MOVE_PROBLEM_CODES, BotMoveLeftoverSchema } from '#shared/bots/moving/bot-move'
import { BotMoveSettingsSchema, type BotMovePeerInput } from '#shared/bots/moving/bot-move-params'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

/** Raised when a change to the peer calls or the package makes two versions unable to move a bot. */
export const BOT_MOVE_PEER_VERSION = 1

const computerShape = () => ({
  version: z.literal(BOT_MOVE_PEER_VERSION),
  name: z.string(),
  platform: z.string(),
  rowSchemas: z.record(z.string(), z.number()),
  problems: z.array(
    z.object({
      code: z.enum(BOT_MOVE_PROBLEM_CODES),
      side: z.enum(['from', 'to']),
      names: z.array(z.string()).optional()
    })
  )
})
const receivedSchema = () => z.object({ received: z.number().int().nonnegative() })
const nothingSchema = () => z.object({})

/** `null` from a long step: still at it, ask again. */
export const BotMovePeerReplies = lazyZodSchema(() =>
  z.object({
    'from-check': z.object({
      ...computerShape(),
      settings: BotMoveSettingsSchema,
      wasPaused: z.boolean(),
      contents: z.object({
        bytes: z.number(),
        chats: z.number(),
        items: z.number(),
        automations: z.number()
      }),
      leftovers: z.array(BotMoveLeftoverSchema)
    }),
    'from-stop': z.object({ idle: z.boolean() }),
    'from-pack': z
      .object({
        sha256: z.string(),
        key: z.string(),
        bytes: z.number().int().positive(),
        leftovers: z.array(BotMoveLeftoverSchema)
      })
      .nullable(),
    'from-read': z.object({ data: z.string() }),
    'from-commit': z.object({ committed: z.boolean() }),
    'from-finish': nothingSchema(),
    'from-cancel': z.object({ canceled: z.boolean() }),
    'to-check': z.object(computerShape()),
    'to-create': z.object({ botId: z.string() }),
    'to-offer': receivedSchema(),
    'to-write': receivedSchema(),
    'to-install': nothingSchema().nullable(),
    'to-start': nothingSchema(),
    'to-abandon': z.object({ abandoned: z.boolean() })
  })
)
export type BotMovePeerReplyMap = z.infer<typeof BotMovePeerReplies>
export type BotMovePeerReply<Action extends BotMovePeerInput['action']> =
  BotMovePeerReplyMap[Action]

/** A refusal travels as an answer, so the driver tells it from a lost connection. */
export const BotMovePeerAnswerSchema = lazyZodSchema(() =>
  z.union([z.object({ refused: z.string() }), z.object({ value: z.unknown() })])
)
