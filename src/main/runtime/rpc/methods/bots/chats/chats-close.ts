// `bots.chats.close`: `orca bot chats close`, for one or many of a bot's chats.
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX, type BotChatCloseOutcome } from '#shared/bots/chats/bot-chat-row'
import { BotChatsClose } from '#shared/rpc-contract/bots-params'
import { closeBotChatOnRequest } from '../../../../../bots/chats/bot-chat-close-request'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { chatPersonOf } from '../../../../../bots/team-share/chat-tab-person'
import { dispatchStarterOf } from '../../../../../bots/team-share/dispatch-starter'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../../core'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { botNamed, namedOrCallerBot } from '../access/caller-bot'

/** Whether the call does the owner's work: their Orca or terminal, or a chat or worker started for them. */
function callsForOwner(context: RpcContext, askingChatId: string | undefined): boolean {
  const { runtime } = context
  const bots = runtime.parts.bots.records.list()
  const { terminalHandle: handle, paneKey } = context.orchestrationCompatibilityEvidence ?? {}
  const caller = handle
    ? { kind: 'terminal' as const, handle, ...(paneKey ? { paneKey } : {}) }
    : { kind: 'system' as const }
  // A teammate's terminal is theirs whatever chat its agent reports.
  return (
    dispatchStarterOf(runtime, bots, caller, context.callerScope) === 'owner' &&
    (!askingChatId || chatPersonOf(runtime, bots, askingChatId).starter === 'owner')
  )
}

export const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotChatsClose,
  handler: async (params, context) => {
    const { runtime } = context
    const personCaller = isPersonRpcCaller(context)
    // A paired computer's CLI cannot say whether its own caller is the owner or a teammate;
    // the owner's paired desktop is already authenticated as the owner (phones and teammates are refused).
    if (context.pairedDeviceId !== undefined && !personCaller) {
      throw new InvalidArgumentError('Run this on the computer the bot lives on.')
    }
    const asking = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
    if (asking && runtime.parts.bots.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    // The asking chat's bot and person are read from the chat host's records.
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    )
    if (!callsForOwner(context, asking)) {
      throw new InvalidArgumentError("Only the owner's own bots and terminals close chats.")
    }
    const bot = params.bot ? botNamed(runtime, params.bot) : namedOrCallerBot(params, context).bot
    const chats: BotChatCloseOutcome[] = []
    for (const raw of params.chatIds) {
      const id = raw.trim()
      const bare = id.startsWith(BOT_CHAT_ID_PREFIX) ? id.slice(BOT_CHAT_ID_PREFIX.length) : id
      const chatId = parseOrcaSessionAddress(bare) ?? bare
      chats.push(
        await closeBotChatOnRequest(runtime, bot, chatId, asking, { allowViewed: personCaller })
      )
    }
    return { bot: bot.name, chats }
  }
})
