import { randomUUID } from 'node:crypto'
import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
import type { Bot } from '../../../../shared/bot-types'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { botAgentSetOfferBody } from '../../../../shared/bots/bot-agent-set-offer'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { getManagedAccountDisplayName } from '../../../../shared/agent-accounts/managed-account-display-names'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { BotAgentSetOffer, BotChatSetAgent } from '../../../../shared/rpc-contract/bots-params'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { refuseBotGroupRoomCard } from '../../../bots/bot-group-session-access'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'
import { botChatTakingMail } from './bots-chat-reach'

type ChatAccountSettings = Partial<
  Pick<
    GlobalSettings,
    'claudeManagedAccounts' | 'codexManagedAccounts' | 'managedAccountDisplayNames'
  >
>

/** Resolves a displayable account label for `orca bot chats` from session record + settings. */
export function resolveChatAccountLabel(
  record: AgentSessionConversationView,
  settings: ChatAccountSettings | undefined
): string | undefined {
  const launchedId = record.launchedAccount?.accountId
  const accountHome = record.launchedAccount?.accountHome ?? record.accountHome
  const legacyPath =
    accountHome && isLegacyAgentSessionAccountHome(accountHome)
      ? normalizeRuntimePathForComparison(accountHome.path)
      : null
  if (record.provider === 'claude' && settings?.claudeManagedAccounts?.length) {
    const match = settings.claudeManagedAccounts.find(
      (account) =>
        (launchedId !== undefined && account.id === launchedId) ||
        (legacyPath !== null &&
          normalizeRuntimePathForComparison(account.managedAuthPath) === legacyPath)
    )
    if (match) {
      return (
        getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', match.id) ??
        match.email
      )
    }
  }
  if (record.provider === 'codex' && settings?.codexManagedAccounts?.length) {
    const match = settings.codexManagedAccounts.find(
      (account) =>
        (launchedId !== undefined && account.id === launchedId) ||
        (legacyPath !== null &&
          normalizeRuntimePathForComparison(account.managedHomePath) === legacyPath)
    )
    if (match) {
      return (
        getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'codex', match.id) ??
        match.email
      )
    }
  }
  if (
    accountHome &&
    !isLegacyAgentSessionAccountHome(accountHome) &&
    accountHome.locator.kind === 'managed'
  ) {
    return accountHome.locator.managedProfileId
  }
  return launchedId || undefined
}

function botNamed(runtime: OrcaRuntimeService, selector: string): Bot {
  runtime.bots.assertEnabled()
  const bots = runtime.bots.list()
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new InvalidArgumentError(`No bot named ${selector}`)
  }
  return bot
}

const BOT_CHAT_SET_AGENT_METHOD = defineMethod({
  name: 'bots.chat.setAgent',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotChatSetAgent,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const raw = params.chatId.trim()
    const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
    const chat = await botChatTakingMail(runtime, bot, chatId)
    if (!chat) {
      throw new InvalidArgumentError(
        `${bot.name} has no active chat ${chatId}. \`orca bot chats --bot ${bot.name}\` lists them.`
      )
    }
    await runtime.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new InvalidArgumentError('Chat session host is unavailable.')
    }
    const outcome = await host.switchChatProvider(chat.sessionId, {
      provider: params.agent,
      ...(params.model !== undefined ? { model: params.model } : {})
    })
    if (!outcome.ok) {
      throw new InvalidArgumentError(outcome.message)
    }
    return {
      bot: bot.name,
      chatId,
      sessionId: chat.sessionId,
      agent: outcome.record.provider,
      ...(outcome.record.options?.model ? { model: outcome.record.options.model } : {})
    }
  }
})

const BOT_AGENT_SET_OFFER_METHOD = defineMethod({
  name: 'bots.agent.setOffer',
  permission: 'workspace',
  share: 'not-shared',
  params: BotAgentSetOffer,
  handler: async (params, { runtime, pairedDeviceId }) => {
    runtime.bots.assertEnabled()
    const callerBot =
      pairedDeviceId === undefined ? botOfSession(runtime.bots, params.callerSessionId) : null
    if (!callerBot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    if (runtime.lookAround.botOfLook(params.callerSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const target = params.bot
      ? botNamed(runtime, params.bot)
      : params.botId
        ? (runtime.bots.list().find((entry) => entry.id === params.botId) ??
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
      previousAgent: target.agent,
      ...(target.launch?.model ? { previousModel: target.launch.model } : {}),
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
    const modelPart = params.model ? ` (${params.model})` : ''
    return {
      offered: true,
      message: `Your owner now sees a confirmation card to switch ${target.name}'s default agent for new chats to ${agentLabel}${modelPart}. Nothing changes until they confirm.`
    }
  }
})

export const BOT_CHAT_AGENT_METHODS = [BOT_CHAT_SET_AGENT_METHOD, BOT_AGENT_SET_OFFER_METHOD]
