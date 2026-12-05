import {
  BotChat,
  BotChatReset,
  type BotChatResetParams
} from '../../../../shared/rpc-contract/bots-params'
import { botHomeMode, type Bot } from '../../../../shared/bot-types'
import { botFirstKickoff } from '../../../../shared/bots/bot-import'
import { releaseReplacedHomes } from '../../../bots/bot-home-chat-name'
import { retryBotKickoff } from '../../../bots/bot-kickoff-retry'
import { BotSessionRefusedError } from '../../../bots/bot-session-refused-error'
import { requireStructuredHost, runtimeBotChats } from '../../../bots/bot-chat-session'
import { namedOrCallerBot } from './bots-caller-bot'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

/** Reads send fingerprints before scanning the full journal; passing explicit send IDs preserves
 *  refused sends that left no journal row so retries verify no owner turn reached the agent. */
function kickoffReads(runtime: RpcContext['runtime']) {
  const reads = async (id: string) => (await requireStructuredHost(runtime)).journalReads(id)
  return {
    fingerprints: async (id: string) => (await reads(id)).sendFingerprints(),
    snapshot: async (id: string, sends: readonly string[]) =>
      (
        await (
          await reads(id)
        ).operationWindow({
          afterSequence: 0,
          operationIds: sends,
          withoutToolOutput: true
        })
      ).snapshot
  }
}

export async function sendOfferKickoff(runtime: RpcContext['runtime'], bot: Bot) {
  if (!bot.firstRun || botHomeMode(bot) === 'cli') {
    return
  }
  runtime.bots.assertEnabled()
  if (bot.chatSessionId && (await kickoffReads(runtime).fingerprints(bot.chatSessionId)).length) {
    return
  }
  const { outcome } = await runtimeBotChats(runtime).sendToChat(
    bot.id,
    botFirstKickoff(bot),
    'bot-created'
  )
  if (outcome.kind === 'refused') {
    throw new BotSessionRefusedError(bot.agent, outcome.refusal)
  }
}

export async function newHomeChat(
  params: BotChatResetParams,
  context: RpcContext
): Promise<{ sessionId: string | null }> {
  const { runtime } = context
  runtime.bots.assertEnabled()
  const { bot, caller, callerBot } = namedOrCallerBot(params, context)
  // Another chat ending this one's Home Chat would cut off a conversation it isn't part of.
  if (caller && callerBot && (callerBot.id !== bot.id || caller !== bot.chatSessionId)) {
    throw new InvalidArgumentError('Only the bot’s own Home Chat can start a new Home Chat.')
  }
  if (botHomeMode(bot) === 'cli') {
    await runtimeBotChats(runtime).retire(bot.id)
    return { sessionId: null }
  }
  // Its old Chat's queued messages move over; bot requests it never read are dropped.
  const sessionId = await runtimeBotChats(runtime).reset(bot.id)
  return { sessionId }
}

export const BOT_KICKOFF_METHODS = [
  defineMethod({
    name: 'bots.chat.open',
    permission: 'workspace',
    params: BotChat,
    handler: async (params, { runtime }): Promise<{ sessionId: string | null }> => {
      runtime.bots.assertEnabled()
      const current = () => runtime.bots.list().find((entry) => entry.id === params.botId)
      const initial = current()
      if (!initial) {
        throw new Error('bot_not_found')
      }
      if (botHomeMode(initial) === 'cli') {
        return { sessionId: null }
      }
      const chats = runtimeBotChats(runtime)
      // Under the Chat's lock, a Home replaced before replaced Homes were renamed is renamed too.
      const sessionId = await chats.withChat(params.botId, async (id) => {
        const opened = current()
        if (opened) {
          await releaseReplacedHomes(await requireStructuredHost(runtime), opened)
        }
        return id
      })
      // The bot's page opens this, at launch too: a kickoff that ended silent gets its one retry.
      const bot = current()
      if (bot) {
        void retryBotKickoff(bot, {
          ...kickoffReads(runtime),
          send: (botId) => chats.sendToChat(botId, botFirstKickoff(bot), 'bot-created')
        }).catch((error: unknown) => console.warn('[bots] first-run kickoff retry failed:', error))
      }
      return { sessionId }
    }
  }),
  defineMethod({
    name: 'bots.kickoff.retry',
    permission: 'workspace',
    params: BotChat,
    // A new bot's Try again: its first turn ended without a word.
    handler: async (params, { runtime }) => {
      runtime.bots.assertEnabled()
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new InvalidArgumentError('bot_not_found')
      }
      if (botHomeMode(bot) === 'cli') {
        return { retried: false }
      }
      const chats = runtimeBotChats(runtime)
      const retried = await retryBotKickoff(
        bot,
        {
          ...kickoffReads(runtime),
          send: (botId) => chats.sendToChat(botId, botFirstKickoff(bot), 'bot-created')
        },
        true
      )
      return { retried }
    }
  }),
  defineMethod({
    name: 'bots.chat.reset',
    permission: 'workspace',
    params: BotChatReset,
    handler: newHomeChat
  })
]
