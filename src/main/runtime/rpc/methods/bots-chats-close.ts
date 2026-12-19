import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatsClose } from '../../../../shared/rpc-contract/bots-params'
import {
  closeBotChatForArchive,
  type BotChatCloseOutcome
} from '../../../bots/bot-chat-archive-close'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'

/** The owner-token CLI and a person's desktop/phone may archive; shared and paired-agent callers may not. */
function assertBotChatsCloseCaller(context: RpcContext): void {
  const pairedAgent = context.caller?.kind === 'paired-device' && context.caller.agent === true
  if (botShareScopeOf(context) || pairedAgent) {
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
    const { bot } = params.bot
      ? { bot: botNamed(runtime, params.bot) }
      : namedOrCallerBot(params, context)
    const currentChatId = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
    const results: BotChatCloseOutcome[] = []
    for (const raw of params.chatIds) {
      const trimmed = raw.trim()
      const withoutChatPrefix = trimmed.startsWith(BOT_CHAT_ID_PREFIX)
        ? trimmed.slice(BOT_CHAT_ID_PREFIX.length)
        : trimmed
      const chatId = parseOrcaSessionAddress(withoutChatPrefix) ?? withoutChatPrefix
      try {
        results.push(await closeBotChatForArchive(runtime, bot.id, chatId, currentChatId))
      } catch {
        results.push({ chatId, status: 'refused', reason: 'uncertain' })
      }
    }
    return { bot: bot.name, results }
  }
})
