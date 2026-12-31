// The bot's old computer in a move: it stops the bot, hands out its package, and at the commit gives
// the bot up for good. Until then a cancel puts everything back; after it, nothing here runs again.
import * as z from 'zod'
import type { Bot } from '#shared/bot-types'
import { BotMoveLeftoverSchema } from '#shared/bots/moving/bot-move'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { releaseHeldBotMail } from '../chats/bot-paused-mail'
import { botTurns } from '../runs/bot-automation-sessions'
import { botHomeFolder } from '../workspaces/bot-home'
import { readBotMoveHome } from './bot-move-home'
import { readBotMovePiece } from './bot-move-inbox'
import {
  botMoveFingerprint,
  forgetBotMoveOutbox,
  packBotMove,
  releaseBotMoveMail
} from './bot-move-pack'
import { readBotMoveRecord, writeBotMoveRecord } from './bot-move-record-file'
import { BotMoveRefusal } from './bot-move-refusal'
import { saveBotMoveChanges } from './bot-move-save'
import { botMoveBotChats, requireBotMoveChatStore } from './bot-move-source-chats'
import { botMoveChatsToRetire, retireBotMoveChats } from './bot-move-source-retire'

const RECORD = 'from.json'

export const BotMoveSourceStateSchema = lazyZodSchema(() =>
  z.object({
    moveId: z.string(),
    botId: z.string().nullable(),
    packed: z
      .object({
        path: z.string(),
        sha256: z.string(),
        key: z.string(),
        bytes: z.number(),
        fingerprint: z.string(),
        targetPlatform: z.string(),
        leftovers: z.array(BotMoveLeftoverSchema)
      })
      .optional(),
    /** The bot is the new computer's from here on. */
    committed: z.literal(true).optional(),
    /** The chats' files to put away once the bot is deleted here. */
    retire: z.array(z.object({ sessionId: z.string(), path: z.string() })).optional(),
    finished: z.literal(true).optional(),
    /** The bot came back, newer than what was kept, which may now expire. */
    replaced: z.literal(true).optional(),
    canceled: z.literal(true).optional()
  })
)
type SourceState = z.infer<typeof BotMoveSourceStateSchema>

const readState = (moveId: string) => readBotMoveRecord(moveId, RECORD, BotMoveSourceStateSchema)
const writeState = (state: SourceState) => writeBotMoveRecord(state.moveId, RECORD, state)

function leavingBot(runtime: OrcaRuntimeService, moveId: string): Bot | undefined {
  return runtime.parts.bots.records
    .list()
    .find((bot) => bot.move?.id === moveId && bot.move.role === 'leaving')
}

async function requireState(moveId: string): Promise<SourceState> {
  const state = await readState(moveId)
  if (!state || state.canceled) {
    throw new BotMoveRefusal('This move was canceled.')
  }
  return state
}

/** The bot takes no new work; `idle` once the turns it was in have ended. Asked until it is. */
export async function stopLeavingBot(
  runtime: OrcaRuntimeService,
  input: { moveId: string; botId: string; peer: string }
): Promise<{ idle: boolean }> {
  const state = await readState(input.moveId)
  if (state?.canceled) {
    throw new BotMoveRefusal('This move was canceled.')
  }
  if (state?.committed) {
    return { idle: true }
  }
  // Before the bot stops: a move that can't read its chats never begins.
  await requireBotMoveChatStore(runtime)
  if (!state) {
    await writeState({ moveId: input.moveId, botId: input.botId })
  }
  const { records } = runtime.parts.bots
  const bot = await records.update(input.botId, (current) => {
    if (current.move) {
      if (current.move.id !== input.moveId) {
        throw new BotMoveRefusal(`${current.name} is already moving.`)
      }
      return null
    }
    return {
      paused: true,
      move: {
        id: input.moveId,
        role: 'leaving',
        peer: input.peer,
        at: Date.now(),
        ...(current.paused ? { wasPaused: true as const } : {})
      }
    }
  })
  return { idle: !(await hasRunningTurn(runtime, bot)) }
}

async function hasRunningTurn(runtime: OrcaRuntimeService, bot: Bot): Promise<boolean> {
  const chats = await botMoveBotChats(runtime, bot)
  return chats.some((record) => botTurns.running(record.sessionId))
}

/** The same package while nothing changed since it was made, else a new one. */
export async function packLeavingBot(
  runtime: OrcaRuntimeService,
  moveId: string,
  targetPlatform: string
) {
  const state = await requireState(moveId)
  const bot = leavingBot(runtime, moveId)
  if (state.packed && (state.committed || !bot)) {
    return state.packed
  }
  if (!bot) {
    throw new BotMoveRefusal('The bot is no longer on its old computer.')
  }
  if (
    state.packed?.targetPlatform === targetPlatform &&
    state.packed.fingerprint === (await botMoveFingerprint(runtime, bot, targetPlatform))
  ) {
    return state.packed
  }
  const packed = { ...(await packBotMove(runtime, bot, moveId, targetPlatform)), targetPlatform }
  await writeState({ ...state, packed })
  return packed
}

export async function readLeavingBotPiece(
  moveId: string,
  offset: number
): Promise<{ data: string }> {
  const { packed } = await requireState(moveId)
  if (!packed) {
    throw new BotMoveRefusal('The bot isn’t packed yet.')
  }
  return { data: (await readBotMovePiece(packed.path, offset)).toString('base64') }
}

/** The point of return: false when the bot changed since its package was made, which packs again. */
export async function commitLeavingBot(
  runtime: OrcaRuntimeService,
  moveId: string,
  sha256: string
): Promise<{ committed: boolean }> {
  const state = await requireState(moveId)
  if (state.committed) {
    return { committed: true }
  }
  const bot = leavingBot(runtime, moveId)
  const { packed } = state
  if (!bot || !packed) {
    throw new BotMoveRefusal('The bot isn’t ready to hand over.')
  }
  if (
    !bot.paused ||
    (await hasRunningTurn(runtime, bot)) ||
    packed.sha256 !== sha256 ||
    packed.fingerprint !== (await botMoveFingerprint(runtime, bot, packed.targetPlatform))
  ) {
    return { committed: false }
  }
  await saveBotMoveChanges(runtime)
  await writeState({ ...state, committed: true })
  return { committed: true }
}

/** Deletes the bot here once it runs on the new computer, so nothing can start it here again. Its
 *  package stays until the bot moves back, and so does a home that holds workspaces, which the move
 *  never carries. */
export async function finishLeavingBot(
  runtime: OrcaRuntimeService,
  moveId: string
): Promise<Record<string, never>> {
  const state = await requireState(moveId)
  if (!state.committed) {
    throw new BotMoveRefusal('The bot hasn’t been handed over.')
  }
  const bot = leavingBot(runtime, moveId)
  // Listed while the bot's records can still name them; put away once its agents have let go.
  const retire = state.retire ?? (bot ? await botMoveChatsToRetire(runtime, bot) : [])
  if (bot) {
    await writeState({ ...state, retire })
    const { workspaces } = await readBotMoveHome(botHomeFolder(bot))
    await runtime.parts.bots.records.delete({
      botId: bot.id,
      deleteFolder: workspaces.length === 0
    })
  }
  await retireBotMoveChats(moveId, retire)
  await writeState({ ...state, retire, finished: true })
  return {}
}

/** The bot moved back here, so what its earlier moves kept is out of date. */
export async function replaceKeptBots(moveIds: readonly string[]): Promise<void> {
  for (const moveId of moveIds) {
    const state = await readState(moveId)
    if (state?.finished && !state.replaced) {
      await writeState({ ...state, replaced: true })
    }
  }
}

/** The bot works here again; refused once it was handed over. Remembered, so a late step does nothing. */
export async function cancelLeavingBot(
  runtime: OrcaRuntimeService,
  moveId: string
): Promise<{ canceled: boolean }> {
  const state = await readState(moveId)
  if (state?.committed) {
    return { canceled: false }
  }
  const bot = leavingBot(runtime, moveId)
  await writeState({ moveId, botId: bot?.id ?? state?.botId ?? null, canceled: true })
  await releaseBotMoveMail(runtime, moveId)
  if (bot) {
    const resumed = await runtime.parts.bots.records.update(bot.id, (current) => ({
      paused: current.move?.wasPaused === true,
      move: null
    }))
    if (!resumed.paused) {
      releaseHeldBotMail(runtime, resumed)
    }
  }
  // The driver forgets a canceled move, so nothing would free the bot after a crash.
  await saveBotMoveChanges(runtime)
  await forgetBotMoveOutbox(moveId)
  return { canceled: true }
}
