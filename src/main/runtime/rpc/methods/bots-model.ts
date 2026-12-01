// `bots.model.*`: one bot's model and effort for its new chats and, by scope, its existing ones, with
// a receipt the host keeps to put each value back. Workers, other agents' chats and global defaults stay.
import type { Bot } from '../../../../shared/bot-types'
import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { BotLaunchSchema } from '../../../../shared/bots/bot-launch'
import {
  botLaunchWithModel,
  sameBotLaunch,
  type BotModelChat,
  type BotModelReceipt,
  type BotModelValues
} from '../../../../shared/bots/bot-model-change'
import {
  BotModelRead,
  BotModelRestore,
  BotModelSet,
  type BotModelRestoreParams,
  type BotModelSetParams
} from '../../../../shared/rpc-contract/bot-model-params'
import { BOT_TOKEN_ENDED, botOfCaller, botOfToken } from '../../../bots/bot-of-caller'
import { readBotModelChats } from '../../../bots/bot-model-chats'
import {
  planRestoredChats,
  skippedBotModelChat,
  writeBotModelChats,
  type PlannedChat
} from '../../../bots/bot-model-chat-batch'
import { beginBotModelReceipt, readBotModelReceipt } from '../../../bots/bot-model-receipts'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

/** Read and changed on the computer that runs the bot: a pairing reads no chat's options today. */
function refusePairing(context: RpcContext): void {
  if (context.pairedDeviceId !== undefined) {
    throw new InvalidArgumentError(
      'Use this on the computer that runs the bot; a bot’s model is not read or changed over a pairing.'
    )
  }
}

function requireBot(context: RpcContext, botId: string): Bot {
  refusePairing(context)
  context.runtime.bots.assertEnabled()
  const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('bot_not_found')
  }
  return bot
}

/** A write's bot, as its Google setup is: a bot's own run changes only its own bot, the owner's
 *  terminal or another agent any bot on this host. */
function requireWritableBot(
  context: RpcContext,
  params: { botToken?: string; callerSessionId?: string },
  botId: string
): Bot {
  const bot = requireBot(context, botId)
  const byToken = botOfToken(context.runtime, params.botToken, undefined)
  if (byToken.kind === 'ended') {
    throw new InvalidArgumentError(BOT_TOKEN_ENDED)
  }
  const caller =
    byToken.kind === 'bot'
      ? byToken.bot
      : botOfCaller(context.runtime, params.callerSessionId, undefined)
  if (caller && caller.id !== bot.id) {
    throw new InvalidArgumentError(
      'A bot changes only its own model. Run this from that bot’s chat, or from your terminal.'
    )
  }
  return bot
}

/** The bot's conversations, read from records: nothing here opens a conversation or starts an agent. */
async function botModelChats(context: RpcContext, bot: Bot): Promise<BotModelChat[]> {
  const { runtime } = context
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const store = readAgentSessionRecordStore()
  return store
    ? readBotModelChats(store, runtime.getOrchestrationDb(), bot, runtime.lookAround)
    : []
}

function botModelView(bot: Bot) {
  return { id: bot.id, name: bot.name, agent: bot.agent, launch: bot.launch ?? null }
}

/** A chat's new values: an effort not given stays only on the model it was picked for, as the bot's
 *  launch keeps its options only while its model does. */
function chatTarget(chat: BotModelChat, params: BotModelSetParams): BotModelValues {
  return {
    model: params.model,
    effort: params.effort ?? (chat.current.model === params.model ? chat.current.effort : null)
  }
}

async function setBotModel(params: BotModelSetParams, context: RpcContext) {
  const bot = requireWritableBot(context, params, params.botId)
  const checked = checkAgentLaunchModelPreferences({
    agent: bot.agent,
    model: params.model,
    effort: params.effort
  })
  if ('refusal' in checked) {
    throw new InvalidArgumentError(checked.refusal.message)
  }
  const appliedLaunch = botLaunchWithModel(bot.launch, params)
  if (!BotLaunchSchema.safeParse(appliedLaunch).success) {
    throw new InvalidArgumentError('Invalid launch choice')
  }
  const dryRun = params.dryRun === true
  const chats =
    params.scope === 'defaults'
      ? []
      : (await botModelChats(context, bot)).filter(
          (chat) => params.scope === 'all-chats' || chat.home
        )
  const planned = chats.map(
    (chat): PlannedChat =>
      skippedBotModelChat(chat) ?? {
        chat,
        target: (now) => chatTarget({ ...chat, current: now }, params)
      }
  )
  // The receipt holds only writes that landed, from before the first one, so a set cut off midway
  // can still be undone, under the id the caller chose and already holds.
  const receipt: BotModelReceipt = {
    botId: bot.id,
    agent: bot.agent,
    previousLaunch: bot.launch ?? null,
    appliedLaunch: bot.launch ?? null,
    launchConfirmed: true,
    chats: []
  }
  const kept = dryRun
    ? null
    : beginBotModelReceipt(context.runtime.getOrchestrationDb(), params.receiptId, receipt)
  try {
    const updated = dryRun
      ? { ...bot, launch: appliedLaunch }
      : await context.runtime.bots.update(bot.id, (current) => {
          // A launch belongs to its agent: one switched meanwhile is not this pick's to change.
          if (current.agent !== bot.agent) {
            return {}
          }
          // In the write itself, ahead of it: what it replaces and writes, unconfirmed until it lands.
          const launch = botLaunchWithModel(current.launch, params)
          receipt.previousLaunch = current.launch ?? null
          receipt.appliedLaunch = launch
          receipt.launchConfirmed = false
          kept?.checkpoint(receipt)
          return { launch }
        })
    if (kept) {
      receipt.appliedLaunch = updated.launch ?? null
      receipt.launchConfirmed = true
      kept.checkpoint(receipt)
    }
    if (updated.agent !== bot.agent) {
      throw new InvalidArgumentError('The bot changed agent meanwhile; nothing else was changed.')
    }
    // Each chat goes in the receipt from inside its write, unconfirmed, then confirmed once it lands or
    // taken out if nothing did; a set cut off between leaves an unconfirmed one, which restore leaves.
    const entries = new Map<string, BotModelReceipt['chats'][number]>()
    const save = () => {
      receipt.chats = [...entries.values()]
      kept?.checkpoint(receipt)
    }
    const results = await writeBotModelChats(context, bot, planned, dryRun, {
      intend: (sessionId, previous, applied) => {
        entries.set(sessionId, { sessionId, previous, applied, confirmed: false })
        save()
      },
      settle: (sessionId, result) => {
        if (result) {
          entries.set(sessionId, {
            sessionId,
            previous: result.previous,
            applied: result.current,
            confirmed: true
          })
        } else {
          entries.delete(sessionId)
        }
        save()
      }
    })
    return {
      bot: botModelView(updated),
      scope: params.scope,
      dryRun,
      launch: {
        previous: dryRun ? (bot.launch ?? null) : receipt.previousLaunch,
        current: updated.launch ?? null
      },
      chats: results,
      receiptId: kept?.id ?? null
    }
  } finally {
    kept?.complete(receipt)
  }
}

async function restoreBotModel(params: BotModelRestoreParams, context: RpcContext) {
  // Before the ledger: a pairing learns nothing of which changes this host keeps.
  refusePairing(context)
  const receipt = readBotModelReceipt(context.runtime.getOrchestrationDb(), params.receiptId)
  if (!receipt) {
    throw new InvalidArgumentError(
      `No model change ${params.receiptId} is kept on this host; it may have been let go.`
    )
  }
  const bot = requireWritableBot(context, params, receipt.botId)
  if (bot.agent !== receipt.agent) {
    throw new InvalidArgumentError(
      `The bot runs ${bot.agent} now, not ${receipt.agent}; that change no longer applies.`
    )
  }
  const dryRun = params.dryRun === true
  // The host's own reading of the bot's chats decides each one, as it did for the set.
  const chats = new Map((await botModelChats(context, bot)).map((chat) => [chat.sessionId, chat]))
  const planned = planRestoredChats(receipt, chats)
  const previousLaunch = bot.launch ?? null
  // The launch goes back the same way: only while it is still what the set left.
  const asSetLeft = (launch: Bot['launch']) =>
    receipt.launchConfirmed && sameBotLaunch(launch, receipt.appliedLaunch)
  let restored = dryRun ? asSetLeft(bot.launch) : false
  const updated = dryRun
    ? restored
      ? { ...bot, launch: receipt.previousLaunch ?? undefined }
      : bot
    : await context.runtime.bots.update(bot.id, (current) => {
        restored = current.agent === receipt.agent && asSetLeft(current.launch)
        return restored ? { launch: receipt.previousLaunch } : {}
      })
  const launchOutcome = !restored
    ? 'skipped-changed'
    : sameBotLaunch(previousLaunch, updated.launch)
      ? 'unchanged'
      : dryRun
        ? 'planned'
        : 'updated'
  return {
    bot: botModelView(updated),
    dryRun,
    launch: { previous: previousLaunch, current: updated.launch ?? null, outcome: launchOutcome },
    chats: await writeBotModelChats(context, bot, planned, dryRun)
  }
}

export const BOT_MODEL_METHODS = [
  defineMethod({
    name: 'bots.model.read',
    permission: 'workspace',
    params: BotModelRead,
    handler: async (params, context) => {
      const bot = requireBot(context, params.botId)
      return { bot: botModelView(bot), chats: await botModelChats(context, bot) }
    }
  }),
  defineMethod({
    name: 'bots.model.set',
    permission: 'workspace',
    params: BotModelSet,
    handler: setBotModel
  }),
  defineMethod({
    name: 'bots.model.restore',
    permission: 'workspace',
    params: BotModelRestore,
    handler: restoreBotModel
  })
]
