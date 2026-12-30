import { randomUUID } from 'node:crypto'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  botAgentSetOfferBody,
  formatBotAgentOfferSpec
} from '../../../../shared/bots/bot-agent-set-offer'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/chats/bot-chat-row'
import { BotAgentSetOffer, BotChatSetAgent } from '../../../../shared/rpc-contract/bots-params'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { refuseBotGroupRoomCard } from '../../../bots/groups/bot-group-session-access'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { clientReadsStructuredSessionAgent } from './structured-sessions/structured-agent-session-policy'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { MEMBER_SCOPED } from '../callers/rpc-method-callers'
import { defineMethod, InvalidArgumentError, notShared, sharedByBot } from '../core'
import { botNamed, namedOrCallerBot } from './bots/access/caller-bot'
import { botChatTakingMail } from './bots/chats/chat-reach'

const BOT_CHAT_SET_AGENT_METHOD = defineMethod({
  name: 'bots.chat.setAgent',
  ...sharedByBot('workspace'),
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotChatSetAgent,
  handler: async (params, context) => {
    const { runtime } = context
    const shareScope = botShareScopeOf(context)
    const { bot, caller } =
      params.bot && !shareScope
        ? { bot: botNamed(runtime, params.bot), caller: undefined }
        : namedOrCallerBot(params, context)
    if (params.bot && shareScope) {
      const requested = params.bot.toLowerCase()
      if (bot.id !== params.bot && bot.name.toLowerCase() !== requested) {
        throw new InvalidArgumentError(`No bot named ${params.bot}`)
      }
    }
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.parts.bots.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    // Like send and setTargetSelection: a client must not leave a chat on an agent it cannot show.
    if (!clientReadsStructuredSessionAgent(context, params.agent)) {
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'clientCapabilityMissing'
      })
    }
    const raw = params.chatId.trim()
    const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
    const chat = await botChatTakingMail(runtime, bot, chatId)
    if (!chat) {
      throw new InvalidArgumentError(
        `${bot.name} has no active chat ${chatId}. \`orca bot chats --bot ${bot.name}\` lists them.`
      )
    }
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new InvalidArgumentError('Chat session host is unavailable.')
    }
    const nextOptions: Record<string, string> = {
      ...params.options,
      ...(params.effort !== undefined ? { effort: params.effort } : {})
    }
    const outcome = await host.mutations.switchChatProvider(chat.sessionId, {
      provider: params.agent,
      keepPermissionMode: true,
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(Object.keys(nextOptions).length > 0 ? { options: nextOptions } : {})
    })
    if (!outcome.ok) {
      throw new InvalidArgumentError(outcome.message)
    }
    return {
      bot: bot.name,
      chatId,
      sessionId: chat.sessionId,
      agent: outcome.record.provider,
      ...(outcome.record.options?.model ? { model: outcome.record.options.model } : {}),
      ...(outcome.record.options?.effort ? { effort: outcome.record.options.effort } : {})
    }
  }
})

const BOT_AGENT_SET_OFFER_METHOD = defineMethod({
  name: 'bots.agent.setOffer',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotAgentSetOffer,
  handler: async (params, { runtime, pairedDeviceId }) => {
    runtime.parts.bots.records.assertEnabled()
    const callerBot =
      pairedDeviceId === undefined
        ? botOfSession(runtime.parts.bots.records, params.callerSessionId)
        : null
    if (!callerBot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    if (runtime.parts.bots.lookAround?.botOfLook(params.callerSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const target = params.bot
      ? botNamed(runtime, params.bot)
      : params.botId
        ? (runtime.parts.bots.records.list().find((entry) => entry.id === params.botId) ??
          (() => {
            throw new InvalidArgumentError(`No bot named ${params.botId}`)
          })())
        : callerBot
    refuseBotGroupRoomCard(params.callerSessionId)
    const host = getStructuredAgentSessionHost()
    const chat = await host?.captureAgentStartDestination(params.callerSessionId)
    if (!host || !chat) {
      throw new InvalidArgumentError('Run this from your chat in Orca.')
    }
    const offeredAt = Date.now()
    const offerId = randomUUID()
    const offer = {
      botId: target.id,
      botName: target.name,
      offerId,
      agent: params.agent,
      ...(params.model ? { model: params.model } : {}),
      ...(params.effort ? { effort: params.effort } : {}),
      previousAgent: target.agent,
      ...(target.launch?.model ? { previousModel: target.launch.model } : {}),
      ...(target.launch?.options?.effort ? { previousEffort: target.launch.options.effort } : {}),
      offeredAt
    }
    const payload = boundPayload(JSON.stringify(offer), PROVIDER_FRAME_PAYLOAD_LIMITS)
    if (payload.truncated) {
      throw new InvalidArgumentError('Agent change offer payload is too large.')
    }
    const appended = await host.appendAgentStart(
      chat,
      {
        body: botAgentSetOfferBody(offer, payload),
        messageId: `bot-agent-set-offer:${offerId}`
      },
      offeredAt
    )
    if (!appended) {
      throw new InvalidArgumentError(
        'Your asking chat changed before the confirmation could be shown.'
      )
    }
    const agentLabel = tuiAgentDisplayName(params.agent) ?? params.agent
    const specPart = formatBotAgentOfferSpec(params.model, params.effort)
    return {
      offered: true,
      message: `Your owner now sees a confirmation card to switch ${target.name}'s default agent for new chats to ${agentLabel}${specPart}. Nothing changes until they confirm.`
    }
  }
})

export const BOT_CHAT_AGENT_METHODS = [BOT_CHAT_SET_AGENT_METHOD, BOT_AGENT_SET_OFFER_METHOD]
