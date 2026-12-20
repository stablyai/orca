import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatsClose } from '../../../../shared/rpc-contract/bots-params'
import {
  closeBotChatForArchive,
  type BotChatCloseOutcome
} from '../../../bots/bot-chat-archive-close'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'

/** Only the owner-token CLI or the in-process desktop may archive; paired identity is not a person proof. */
function assertBotChatsCloseCaller(context: RpcContext): void {
  if (botShareScopeOf(context) || context.caller?.kind === 'paired-device') {
    throw new InvalidArgumentError('Only the owner workspace closes bot chats.')
  }
}

export const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  params: BotChatsClose,
  handler: async (params, context) => {
    assertBotChatsCloseCaller(context)
    const { runtime } = context
    if (
      context.pairedDeviceId === undefined &&
      params.callerSessionId &&
      runtime.lookAround.botOfLook(params.callerSessionId)
    ) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const { bot } = params.bot
      ? { bot: botNamed(runtime, params.bot) }
      : namedOrCallerBot(params, context)
    if (context.pairedDeviceId === undefined && params.callerSessionId) {
      const { callerBot } = namedOrCallerBot(
        { botId: bot.id, callerSessionId: params.callerSessionId },
        context
      )
      if (callerBot && callerBot.id !== bot.id) {
        throw new InvalidArgumentError('A bot agent may only close its own bot’s chats.')
      }
    }
    const currentChatId = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
    const chatIds = params.chatIds.map((raw) => {
      const trimmed = raw.trim()
      const withoutChatPrefix = trimmed.startsWith(BOT_CHAT_ID_PREFIX)
        ? trimmed.slice(BOT_CHAT_ID_PREFIX.length)
        : trimmed
      return parseOrcaSessionAddress(withoutChatPrefix) ?? withoutChatPrefix
    })
    try {
      await ensurePersistedStructuredAgentSessionHostUnlessRefused(
        runtime.ensureStructuredAgentSessionHost.bind(runtime)
      )
    } catch {
      return {
        bot: bot.name,
        results: chatIds.map((chatId) => ({
          chatId,
          status: 'refused' as const,
          reason: 'uncertain' as const
        }))
      }
    }
    const results: BotChatCloseOutcome[] = []
    for (const chatId of chatIds) {
      try {
        results.push(await closeBotChatForArchive(runtime, bot.id, chatId, currentChatId))
      } catch {
        results.push({ chatId, status: 'refused', reason: 'uncertain' })
      }
    }
    return { bot: bot.name, results }
  }
})
