// `bots.chats.setHidden`: hide (park) or unhide one or more idle side chats while keeping them live.
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX, type BotChatHideOutcome } from '#shared/bots/chats/bot-chat-row'
import { BotChatsSetHidden } from '#shared/rpc-contract/bots-params'
import { setBotChatHiddenOnRequest } from '../../../../../bots/chats/bot-chat-hide'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import { defineMethod, InvalidArgumentError, notShared } from '../../../core'
import { botNamed, namedOrCallerBot } from '../access/caller-bot'
import { callsForOwner } from './chats-close'

export const BOT_CHATS_SET_HIDDEN_METHOD = defineMethod({
  name: 'bots.chats.setHidden',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotChatsSetHidden,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.parts.bots.records.assertEnabled()
    const asking = params.callerSessionId
    if (asking && runtime.parts.bots.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    )
    if (!callsForOwner(context, asking)) {
      throw new InvalidArgumentError(
        "Only the owner's own bots and terminals hide or unhide chats."
      )
    }
    const bot = params.bot ? botNamed(runtime, params.bot) : namedOrCallerBot(params, context).bot
    const chats: BotChatHideOutcome[] = []
    for (const raw of params.chatIds) {
      const id = raw.trim()
      const bare = id.startsWith(BOT_CHAT_ID_PREFIX) ? id.slice(BOT_CHAT_ID_PREFIX.length) : id
      const chatId = parseOrcaSessionAddress(bare) ?? bare
      chats.push(await setBotChatHiddenOnRequest(runtime, bot, chatId, params.hidden))
    }
    return { bot: bot.name, chats }
  }
})
