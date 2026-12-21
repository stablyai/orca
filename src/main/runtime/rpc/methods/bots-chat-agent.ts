import { randomUUID } from 'node:crypto'
import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
import type { Bot } from '../../../../shared/bot-types'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  botAgentSetOfferBody,
  formatBotAgentOfferSpec
} from '../../../../shared/bots/bot-agent-set-offer'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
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
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { clientReadsStructuredSessionAgent } from './structured-sessions/structured-agent-session-policy'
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

/** The account settings `orca bot chats` labels accounts from; absent when the store is not up. */
function readChatAccountSettings(
  runtime: Partial<Pick<OrcaRuntimeService, 'requireStore'>>
): ChatAccountSettings | undefined {
  try {
    return runtime.requireStore?.().getSettings()
  } catch {
    return undefined
  }
}

/** Labels a chat's account for `orca bot chats` from the runtime's settings. */
export function chatAccountResolver(
  runtime: Partial<Pick<OrcaRuntimeService, 'requireStore'>>
): (record: AgentSessionConversationView) => string | undefined {
  const settings = readChatAccountSettings(runtime)
  return (record) => resolveChatAccountLabel(record, settings)
}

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
          (normalizeRuntimePathForComparison(account.managedAuthPath) === legacyPath ||
            (account.wslLinuxAuthPath != null &&
              normalizeRuntimePathForComparison(account.wslLinuxAuthPath) === legacyPath)))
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

/** Extracts displayable agent, model, effort, and account fields for a `bots.chats` row. */
export function resolveChatRuntimeFields(
  record: AgentSessionConversationView,
  resolveAccount?: (record: AgentSessionConversationView) => string | undefined
): { agent?: string; model?: string; effort?: string; account?: string } {
  const agent = typeof record.provider === 'string' && record.provider ? record.provider : undefined
  const model =
    typeof record.options?.model === 'string' && record.options.model
      ? record.options.model
      : undefined
  const effort =
    typeof record.options?.effort === 'string' && record.options.effort
      ? record.options.effort
      : undefined
  const account = resolveAccount?.(record)
  return {
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(account ? { account } : {})
  }
}

/** A bot by id or name (any case), read from the roster alone: no bot's waits or items are built. */
export function botNamed(runtime: OrcaRuntimeService, selector: string): Bot {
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
    if (asking && runtime.lookAround?.botOfLook(asking)) {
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
    await runtime.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new InvalidArgumentError('Chat session host is unavailable.')
    }
    const nextOptions: Record<string, string> = {
      ...params.options,
      ...(params.effort !== undefined ? { effort: params.effort } : {})
    }
    const outcome = await host.switchChatProvider(chat.sessionId, {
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
