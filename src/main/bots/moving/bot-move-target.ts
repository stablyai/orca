// The bot's new computer in a move: the bot is made paused, its package is taken in and laid out, and
// it does nothing until the old computer gave it up and the start arrives.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import type { BotMovePeerInput, BotMoveSettings } from '#shared/bots/moving/bot-move-params'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeBotChats } from '../chats/bot-chat-session'
import { botHomeFolder } from '../workspaces/bot-home'
import { botMoveReceivedBytes, clearBotMoveInbox, writeBotMovePiece } from './bot-move-inbox'
import { BOT_MOVE_NOTE_FILE } from './bot-move-note'
import { BotMoveRefusal } from './bot-move-refusal'
import { saveBotMoveChanges } from './bot-move-save'
import {
  readBotMoveTargetState,
  writeBotMoveTargetState,
  type BotMoveTargetState
} from './bot-move-target-state'
import { forgetBotMoveStaging, undoBotMoveUnpack, unpackBotMove } from './bot-move-unpack'

type PeerInput<Action extends BotMovePeerInput['action']> = Extract<
  BotMovePeerInput,
  { action: Action }
>

function arrivingBot(runtime: OrcaRuntimeService, moveId: string): Bot | undefined {
  return runtime.parts.bots.records
    .list()
    .find((bot) => bot.move?.id === moveId && bot.move.role === 'arriving')
}

async function requireArriving(
  runtime: OrcaRuntimeService,
  moveId: string
): Promise<{ state: BotMoveTargetState; bot: Bot }> {
  const state = await readBotMoveTargetState(moveId)
  const bot = arrivingBot(runtime, moveId)
  if (!state || state.abandoned || !bot) {
    throw new BotMoveRefusal('The bot being set up on the new computer is gone.')
  }
  return { state, bot }
}

function originOf(settings: BotMoveSettings, move: NonNullable<Bot['move']>) {
  const { members, notifications, slackMirror, lookAround, tidyUp, itemsStale } = settings
  const { codeWork, questions } = settings
  return {
    members,
    notifications,
    slackMirror,
    lookAround,
    tidyUp,
    itemsStale,
    codeWork,
    questions,
    paused: true,
    move,
    // Its soul and memory come in the package, so first-run setup never runs.
    firstRun: undefined
  }
}

/** The bot this move makes here, made once however often it is asked for. */
export async function createArrivingBot(
  runtime: OrcaRuntimeService,
  { moveId, peer, settings, wasPaused }: PeerInput<'to-create'>
): Promise<{ botId: string }> {
  const state = await readBotMoveTargetState(moveId)
  if (state?.abandoned) {
    throw new BotMoveRefusal('This move was canceled.')
  }
  const made = arrivingBot(runtime, moveId)
  if (state?.started && state.botId) {
    return { botId: state.botId }
  }
  if (!state) {
    await writeBotMoveTargetState({ moveId, botId: null, peer })
  }
  const bot =
    made ??
    (await runtime.parts.bots.records.create(
      {
        name: settings.name,
        agent: settings.agent,
        launch: settings.launch,
        permissionMode: settings.permissionMode,
        // An uploaded picture comes in the package.
        ...(settings.avatar?.startsWith('upload') ? {} : { avatar: settings.avatar }),
        avatarColor: settings.avatarColor ?? undefined,
        avatarOutfit: settings.avatarOutfit ?? undefined
      },
      originOf(settings, {
        id: moveId,
        role: 'arriving',
        peer,
        at: Date.now(),
        ...(wasPaused ? { wasPaused: true } : {})
      })
    ))
  if (state?.botId !== bot.id) {
    await writeBotMoveTargetState({ ...state, moveId, botId: bot.id, peer })
  }
  return { botId: bot.id }
}

/** Takes the package's hash and key; another package than the last one replaces what it left. */
export async function offerBotMovePackage(
  runtime: OrcaRuntimeService,
  { moveId, sha256, key, bytes }: PeerInput<'to-offer'>
): Promise<{ received: number }> {
  const known = await readBotMoveTargetState(moveId)
  if (known?.started) {
    return { received: bytes }
  }
  const { state, bot } = await requireArriving(runtime, moveId)
  if (state.package?.sha256 === sha256) {
    return { received: state.installed ? bytes : await botMoveReceivedBytes(moveId, bytes) }
  }
  if (state.unpacking) {
    await undoBotMoveUnpack(runtime, bot, state.unpacking)
  }
  await clearBotMoveInbox(moveId)
  await writeBotMoveTargetState({
    moveId,
    botId: bot.id,
    peer: state.peer,
    package: { sha256, key, bytes }
  })
  return { received: 0 }
}

export async function receiveBotMovePackage(
  runtime: OrcaRuntimeService,
  { moveId, offset, data }: PeerInput<'to-write'>
): Promise<{ received: number }> {
  const { state } = await requireArriving(runtime, moveId)
  if (!state.package) {
    throw new BotMoveRefusal('The new computer isn’t waiting for a package.')
  }
  const total = state.package.bytes
  const bytes = Buffer.from(data, 'base64')
  return { received: await writeBotMovePiece(moveId, { offset, bytes, total }) }
}

export async function installArrivingBot(
  runtime: OrcaRuntimeService,
  moveId: string
): Promise<Record<string, never>> {
  const known = await readBotMoveTargetState(moveId)
  if (known?.installed && !known.abandoned) {
    return {}
  }
  const { state, bot } = await requireArriving(runtime, moveId)
  if (!state.package) {
    throw new BotMoveRefusal('The new computer has no package to set up.')
  }
  // One that stopped partway is taken back first, then this one starts clean.
  const clean = { ...state, unpacking: undefined, package: state.package }
  if (state.unpacking) {
    await undoBotMoveUnpack(runtime, bot, state.unpacking)
    await writeBotMoveTargetState(clean)
  }
  // Read again: undoing put back the Home it had.
  const laid = await unpackBotMove(runtime, arrivingBot(runtime, moveId) ?? bot, clean)
  await saveBotMoveChanges(runtime)
  await writeBotMoveTargetState({ ...clean, ...laid, installed: true })
  await clearBotMoveInbox(moveId)
  return {}
}

/** The bot is this computer's now. Safe to repeat: the first turn is sent once. */
export async function startArrivingBot(
  runtime: OrcaRuntimeService,
  { moveId, schedulesOn }: PeerInput<'to-start'>
): Promise<Record<string, never>> {
  const known = await readBotMoveTargetState(moveId)
  const bot = arrivingBot(runtime, moveId)
  if (known?.started && !bot) {
    return {}
  }
  if (!known?.installed || known.abandoned) {
    throw new BotMoveRefusal('The bot isn’t set up on the new computer yet.')
  }
  if (bot) {
    const listed = new Set(
      runtime.parts.commands.automations.list().map((automation) => automation.id)
    )
    for (const id of schedulesOn ? (known.turnOn ?? []) : []) {
      if (listed.has(id)) {
        await runtime.parts.commands.automations.update(id, { enabled: true })
      }
    }
    await runtime.parts.bots.records.update(bot.id, (current) => ({
      paused: current.move?.wasPaused === true,
      move: null
    }))
  }
  await saveBotMoveChanges(runtime)
  // The key and the undo list go: nothing opens the package or takes the bot back any more.
  const { package: _key, unpacking: _undo, ...kept } = known
  await writeBotMoveTargetState({ ...kept, started: true })
  if (bot && !known.started && !bot.move?.wasPaused) {
    void sendFirstTurn(runtime, bot, known.peer)
  }
  return {}
}

async function sendFirstTurn(runtime: OrcaRuntimeService, bot: Bot, peer: string): Promise<void> {
  try {
    const note = await readFile(join(botHomeFolder(bot), BOT_MOVE_NOTE_FILE), 'utf8').catch(
      () => `You moved here from ${peer}.`
    )
    await runtimeBotChats(runtime).sendToChat(
      bot.id,
      'owner',
      `${note}\n\n(This is also in ${BOT_MOVE_NOTE_FILE} in your home. No need to act on it now; say in one line that you are ready.)`,
      'bot-created'
    )
  } catch (error) {
    console.warn('[bots] a moved bot’s first turn failed:', error)
  }
}

/** Takes the bot being set up away again; a started one stays. Remembered, so a late step does nothing. */
export async function abandonArrivingBot(
  runtime: OrcaRuntimeService,
  moveId: string
): Promise<{ abandoned: boolean }> {
  const state = await readBotMoveTargetState(moveId)
  if (state?.started) {
    return { abandoned: false }
  }
  const bot = arrivingBot(runtime, moveId)
  if (bot) {
    if (state?.unpacking) {
      await undoBotMoveUnpack(runtime, bot, state.unpacking)
    }
    await runtime.parts.bots.records.delete({ botId: bot.id, deleteFolder: true })
  }
  await writeBotMoveTargetState({
    moveId,
    botId: state?.botId ?? null,
    peer: state?.peer ?? '',
    abandoned: true
  })
  await clearBotMoveInbox(moveId)
  await forgetBotMoveStaging(moveId)
  return { abandoned: true }
}
