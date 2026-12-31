// What the bot's new computer keeps about a move outside the bot's record: the package's key, which
// clients never read, and the exact list an unpack that stopped partway is taken back by.
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { BOT_MOVE_CHAT_AGENTS } from './bot-move-chats'
import { readBotMoveRecord, writeBotMoveRecord } from './bot-move-record-file'

const RECORD = 'to.json'

const BotMoveUnpackingSchema = lazyZodSchema(() =>
  z.object({
    /** The Home chat before the unpack, put back when it is undone. */
    homeChat: z.string().nullable(),
    chats: z.array(z.string()),
    /** Conversations written: the temp name is always the move's own, the destination only while it
     *  still holds what is recorded here. */
    written: z.array(
      z.object({
        agent: z.enum(BOT_MOVE_CHAT_AGENTS),
        temp: z.string(),
        destination: z.string(),
        placed: z.record(z.string(), z.string()).optional(),
        folderMade: z.boolean().optional()
      })
    ),
    itemUids: z.array(z.string()),
    workIds: z.array(z.string()),
    automationIds: z.array(z.string()).optional(),
    lookAround: z.literal(true).optional()
  })
)
export type BotMoveUnpacking = z.infer<typeof BotMoveUnpackingSchema>

export const BotMoveTargetStateSchema = lazyZodSchema(() =>
  z.object({
    moveId: z.string(),
    botId: z.string().nullable(),
    peer: z.string(),
    package: z.object({ sha256: z.string(), key: z.string(), bytes: z.number() }).optional(),
    unpacking: BotMoveUnpackingSchema.optional(),
    installed: z.literal(true).optional(),
    /** The schedules the start may turn on. */
    turnOn: z.array(z.string()).optional(),
    started: z.literal(true).optional(),
    abandoned: z.literal(true).optional()
  })
)
export type BotMoveTargetState = z.infer<typeof BotMoveTargetStateSchema>

export function readBotMoveTargetState(moveId: string): Promise<BotMoveTargetState | null> {
  return readBotMoveRecord(moveId, RECORD, BotMoveTargetStateSchema)
}

export function writeBotMoveTargetState(state: BotMoveTargetState): Promise<void> {
  return writeBotMoveRecord(state.moveId, RECORD, state)
}
