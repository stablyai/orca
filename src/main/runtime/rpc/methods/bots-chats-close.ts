// `bots.chats.close`: `orca bot chats close`, one call for one or many of a bot's chats.
import type { Bot } from '../../../../shared/bot-types'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { BotChatCloseOutcome } from '../../../../shared/bots/bot-chat-row'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { BotChatClose } from '../../../../shared/rpc-contract/bots-params'
import { closeBotChatOnRequest } from '../../../bots/bot-chat-close-request'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { canonicalOrcaSessionId } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'

const UNVERIFIED =
  'A bot can only close its own chats, from its own chat on this computer. Run this from the bot’s chat.'
const CAN_ONLY_OWN = 'A bot can only close its own chats.'

/** Ends some of a bot's side chats: each keeps its history, takes no mail and leaves the list. */
export const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  params: BotChatClose,
  handler: async (params, context) => {
    const { runtime } = context
    let bot: Bot
    let asking: string | undefined
    if (isAgentRpcCaller(context.caller)) {
      // An agent caller is the session the host verified (`orchestrationCaller`), never a
      // declared `callerSessionId`: with no verified session the call is refused.
      const verified = sessionCallerOf(context.orchestrationCaller)
      if (!verified) {
        throw new InvalidArgumentError(UNVERIFIED)
      }
      const declared = params.callerSessionId
      if (
        declared !== undefined &&
        (!isOrcaSessionId(declared) ||
          canonicalOrcaSessionId(declared) !== canonicalOrcaSessionId(verified.sessionId))
      ) {
        throw new InvalidArgumentError(
          `This caller is agent session ${verified.sessionId} and cannot act as ${declared}.`
        )
      }
      const callerBot = botOfSession(runtime.bots, verified.sessionId)
      if (params.bot) {
        bot = botNamed(runtime, params.bot)
      } else if (callerBot) {
        bot = callerBot
      } else {
        throw new InvalidArgumentError('Name the bot with --bot, or run this from the bot’s chat.')
      }
      if (!callerBot || callerBot.id !== bot.id) {
        throw new InvalidArgumentError(
          `${CAN_ONLY_OWN} ${callerBot?.name ?? 'This chat'} cannot close ${bot.name}'s chats.`
        )
      }
      asking = verified.sessionId
    } else {
      // The owner in Orca (desktop; a paired person) may name any bot. A local terminal
      // call lands in the agent branch above with no verified session and is refused: it
      // cannot be told from an agent whose session env was cleared, so a terminal closes
      // only its own bot's chats, from that bot's verified chat.
      const named = params.bot
        ? { bot: botNamed(runtime, params.bot), caller: undefined }
        : namedOrCallerBot(params, context)
      bot = named.bot
      asking =
        named.caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    }
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const chats: BotChatCloseOutcome[] = []
    for (const raw of new Set(params.chatIds.map((id) => id.trim()))) {
      const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
      // One at a time: each close takes the session lane and may hand Runs to the Home Chat.
      chats.push(
        await closeBotChatOnRequest(runtime, bot, chatId, asking ?? null, params.force ?? false)
      )
    }
    return { bot: bot.name, chats }
  }
})
