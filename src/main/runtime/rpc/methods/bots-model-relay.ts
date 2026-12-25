import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BotModelRelayRead,
  BotModelRelaySet,
  BotModelRelaySwitchSlot,
  type BotModelRelayReadParams,
  type BotModelRelayReadResult,
  type BotModelRelaySetParams,
  type BotModelRelaySwitchSlotParams,
  type BotModelRelayMutationResult
} from '#shared/rpc-contract/bot-model-relay-params'
import { ownerOnly } from './bots-caller-gates'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import type { Bot } from '#shared/bot-types'

function botById(runtime: RpcContext['runtime'], botId: string): Bot {
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

function ownerRelayGate(context: RpcContext, botId: string): Bot {
  const refusal = 'Only the bot owner can change model relay.'
  ownerOnly(context, refusal)
  if (botShareScopeOf(context)) {
    throw new InvalidArgumentError(refusal)
  }
  return botById(context.runtime, botId)
}

export async function readBotModelRelay(
  params: BotModelRelayReadParams,
  context: RpcContext
): Promise<BotModelRelayReadResult> {
  const bot = botById(context.runtime, params.botId)
  if (bot.modelRelay) {
    await context.runtime.modelRelay.ensureHydrated()
  }
  const { config, state } = context.runtime.modelRelay.read(bot.id)
  return { botId: bot.id, config, state }
}

export async function setBotModelRelay(
  params: BotModelRelaySetParams,
  context: RpcContext
): Promise<BotModelRelayMutationResult> {
  const bot = ownerRelayGate(context, params.botId)
  const previous = bot.modelRelay ?? null
  const updated = await context.runtime.bots.update(bot.id, {
    modelRelay: params.modelRelay
  })
  const result = await context.runtime.modelRelay.setConfig(
    updated.id,
    updated.modelRelay ?? null,
    previous
  )
  return {
    botId: updated.id,
    config: result.config,
    state: result.state,
    bot: updated
  }
}

export async function switchBotModelRelaySlot(
  params: BotModelRelaySwitchSlotParams,
  context: RpcContext
): Promise<BotModelRelayMutationResult> {
  const bot = ownerRelayGate(context, params.botId)
  const result = await context.runtime.modelRelay.switchSlot(bot.id, params.slot)
  const read = context.runtime.modelRelay.read(bot.id)
  return {
    botId: result.bot.id,
    config: read.config,
    state: result.state,
    bot: result.bot,
    slot: params.slot
  }
}

export const BOT_MODEL_RELAY_METHODS = [
  defineMethod({
    name: 'bots.modelRelay.read',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: BotModelRelayRead,
    handler: readBotModelRelay
  }),
  defineMethod({
    name: 'bots.modelRelay.set',
    ...notShared('workspace'),
    params: BotModelRelaySet,
    handler: setBotModelRelay
  }),
  defineMethod({
    name: 'bots.modelRelay.switchSlot',
    ...notShared('workspace'),
    params: BotModelRelaySwitchSlot,
    handler: switchBotModelRelaySlot
  })
]
