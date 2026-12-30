// One computer's part in a move, as the computer driving it asks: by RPC over the pairing, or in
// this process when it is the same computer.
import { hostname } from 'node:os'
import type { BotMoveProblem } from '#shared/bots/moving/bot-move'
import { BotMoveSettingsSchema, type BotMovePeerInput } from '#shared/bots/moving/bot-move-params'
import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { hostOffersNewChatAgent } from '../../runtime/rpc/methods/bots/roster/agent-choices'
import { BotItemError } from '../items/bot-item-error'
import { BotMovePackageError } from './bot-move-package'
import { BOT_MOVE_PEER_VERSION, type BotMovePeerReplyMap } from './bot-move-peer-replies'
import { inBotMoveQueue, longBotMoveStep } from './bot-move-queue'
import { BotMoveRefusal } from './bot-move-refusal'
import { botMoveRowSchemas } from './bot-move-row-schemas'
import {
  cancelLeavingBot,
  commitLeavingBot,
  finishLeavingBot,
  packLeavingBot,
  readLeavingBotPiece,
  replaceKeptBots,
  stopLeavingBot
} from './bot-move-source'
import { checkBotMoveSource } from './bot-move-source-facts'
import {
  abandonArrivingBot,
  createArrivingBot,
  installArrivingBot,
  offerBotMovePackage,
  receiveBotMovePackage,
  startArrivingBot
} from './bot-move-target'

type Values = BotMovePeerReplyMap[keyof BotMovePeerReplyMap]

function computer(rowSchemas: Record<string, number>, problems: BotMoveProblem[]) {
  return {
    version: BOT_MOVE_PEER_VERSION,
    name: hostname().replace(/\.local$/, '') || 'another computer',
    platform: process.platform,
    rowSchemas,
    problems
  } as const
}

async function checkSource(
  runtime: OrcaRuntimeService,
  { botId, targetPlatform }: Extract<BotMovePeerInput, { action: 'from-check' }>
) {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new BotMoveRefusal('The bot is no longer on that computer.')
  }
  const { problems, ...facts } = await checkBotMoveSource(runtime, bot, targetPlatform)
  return {
    ...computer(await botMoveRowSchemas(runtime), problems),
    ...facts,
    settings: BotMoveSettingsSchema.parse(bot),
    wasPaused: bot.paused
  }
}

async function checkTarget(
  runtime: OrcaRuntimeService,
  { agent }: Extract<BotMovePeerInput, { action: 'to-check' }>
) {
  if (!runtime.parts.bots.records.enabled()) {
    return computer({}, [{ code: 'bots-off', side: 'to' }])
  }
  return computer(
    await botMoveRowSchemas(runtime),
    (await hostOffersNewChatAgent(runtime, agent))
      ? []
      : [{ code: 'agent-missing', side: 'to', names: [agent] }]
  )
}

async function act(runtime: OrcaRuntimeService, input: BotMovePeerInput): Promise<Values> {
  switch (input.action) {
    case 'from-check':
      return await checkSource(runtime, input)
    case 'to-check':
      return await checkTarget(runtime, input)
    case 'from-pack': {
      const { moveId, targetPlatform } = input
      const packed = await longBotMoveStep(moveId, 'pack', () =>
        packLeavingBot(runtime, moveId, targetPlatform)
      )
      return (
        packed && {
          sha256: packed.sha256,
          key: packed.key,
          bytes: packed.bytes,
          leftovers: packed.leftovers
        }
      )
    }
    case 'to-install':
      return await longBotMoveStep(input.moveId, 'install', () =>
        installArrivingBot(runtime, input.moveId)
      )
    case 'from-stop':
      return await inBotMoveQueue(input.moveId, () => stopLeavingBot(runtime, input))
    case 'from-read':
      return await readLeavingBotPiece(input.moveId, input.offset)
    case 'from-commit':
      return await inBotMoveQueue(input.moveId, () =>
        commitLeavingBot(runtime, input.moveId, input.sha256)
      )
    case 'from-finish':
      return await inBotMoveQueue(input.moveId, () => finishLeavingBot(runtime, input.moveId))
    case 'from-cancel':
      return await inBotMoveQueue(input.moveId, () => cancelLeavingBot(runtime, input.moveId))
    case 'to-create':
      return await inBotMoveQueue(input.moveId, () => createArrivingBot(runtime, input))
    case 'to-offer':
      return await inBotMoveQueue(input.moveId, () => offerBotMovePackage(runtime, input))
    case 'to-write':
      return await inBotMoveQueue(input.moveId, () => receiveBotMovePackage(runtime, input))
    case 'to-start':
      return await inBotMoveQueue(input.moveId, async () => {
        const started = await startArrivingBot(runtime, input)
        await replaceKeptBots(input.replaces ?? [])
        return started
      })
    case 'to-abandon':
      return await inBotMoveQueue(input.moveId, () => abandonArrivingBot(runtime, input.moveId))
  }
}

export async function answerBotMovePeer(
  runtime: OrcaRuntimeService,
  input: BotMovePeerInput
): Promise<{ refused: string } | { value: Values }> {
  try {
    return { value: await act(runtime, input) }
  } catch (error) {
    if (
      error instanceof BotMoveRefusal ||
      error instanceof BotMovePackageError ||
      error instanceof BotItemError
    ) {
      return { refused: errorMessage(error) }
    }
    throw error
  }
}
