// Syncs a bot's default agent and launch options when the owner's Home Chat switches harness.
import type { ConfiguredChatPermission } from '../../../shared/agent-launch/permissions/agent-chat-switch-permission'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import {
  hasTypedAgentPermission,
  resolveAgentPermission
} from '../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { isBotAgent, type Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeSwitchKey } from '#shared/bots/settings/bot-agent-setup'
import { botFallbackHoldState } from '#shared/bots/fallback/bot-fallback-holds'
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { botLaunchFromChoices, BotLaunchSchema } from '../../../shared/bots/chats/bot-launch'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { SharedFallbackAgentsSettings } from '#shared/bots/fallback/shared-fallback-agents'
import type {
  ProviderSwitchSource,
  ProviderSwitchedHook
} from '../../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotController } from '../core/bot-controller'
import { botHomeFolder } from '../workspaces/bot-home'
import { type BotAgentFallbackDeps, createBotAgentFallback } from '../bot-agent-fallback'
import { linkBotOwnSkills } from '../skills/bot-own-skills'
import { botEffectiveLaunchOptions } from './bot-start-options'
import {
  configuredChatPermissionMode,
  type NewChatPermissionSettings
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type BotProviderSwitchSyncOptions = {
  rootOfSession?: (sessionId: string) => string
  /** The bot whose current group seat this session is; undefined once it left. */
  groupMemberBotId?: (sessionId: string) => string | undefined
  platform?: NodeJS.Platform
  automationTargetOf?: BotAgentFallbackDeps['automationTargetOf']
}

export function createBotProviderSwitchSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'>
    onSessionObserved?: (record: AgentSessionRecord) => void
    /** A usage limit moved the chat to its next agent: its bot's own agent stays as it is. */
    fallbackSwitched?: (
      record: AgentSessionRecord,
      previousProvider?: string,
      clientMessageId?: string
    ) => Promise<boolean>
  }
) {
  const sync: ProviderSwitchedHook = async (
    record: AgentSessionRecord,
    previousProvider?: string,
    typedBy?: AgentJournalMessageItem['typedBy'],
    source?: ProviderSwitchSource,
    clientMessageId?: string
  ): Promise<void> => {
    deps.onSessionObserved?.(record)
    if (await deps.fallbackSwitched?.(record, previousProvider, clientMessageId)) {
      return
    }
    const bot = deps.botOfRecord(record)
    if (!bot || !isBotAgent(record.provider)) {
      return
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    if (source === 'default-follow') {
      if (botHomeOfSession(bot, record.sessionId, rootOf) !== 'owner') {
        return
      }
      await deps.bots.setHome(bot.id, 'owner', {
        sessionId: record.sessionId,
        agent: record.provider,
        onlyIfSameHomeRoot: rootOf
      })
      return
    }
    if (
      typedBy &&
      typedBy.by !== 'host' &&
      (typedBy.own === false || (typedBy.own !== true && (bot.shares?.length ?? 0) > 0))
    ) {
      return
    }
    if (botHomeOfSession(bot, record.sessionId, rootOf) !== 'owner') {
      return
    }
    const parsedLaunch = botLaunchFromChoices({ options: record.options })
    const launch =
      parsedLaunch && BotLaunchSchema.safeParse(parsedLaunch).success ? parsedLaunch : null
    const updated = await deps.bots.setHome(
      bot.id,
      'owner',
      { sessionId: record.sessionId, agent: record.provider },
      { agent: record.provider, launch }
    )
    await linkBotOwnSkills(botHomeFolder(updated), {
      agent: record.provider,
      ...(deps.platform ? { platform: deps.platform } : {})
    }).catch((error: unknown) => {
      console.warn("[bots] the bot's own skills could not be linked", updated.id, error)
    })
  }
  const ownerKey: NonNullable<ProviderSwitchedHook['ownerHomeSwitchKey']> = (r, t, tb) => {
    const b = deps.botOfRecord(r)
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    const other =
      tb && tb.by !== 'host' && (tb.own === false || (tb.own !== true && !!b?.shares?.length))
    return b && isBotAgent(t) && !other && botHomeOfSession(b, r.sessionId, rootOf) === 'owner'
      ? botHomeSwitchKey(b, t)
      : undefined
  }
  sync.isOwnerHomeSwitch = (...args) => ownerKey(...args) !== undefined
  sync.ownerHomeSwitchKey = ownerKey
  return sync
}

export function botDefaultTarget(
  bot: Pick<Bot, 'agent' | 'launch'>,
  settings: Parameters<typeof botEffectiveLaunchOptions>[0]
): StructuredAgentSessionTargetSelection {
  const options = botEffectiveLaunchOptions(settings, bot)
  return {
    agent: bot.agent,
    ...(Object.keys(options).length > 0 ? { options } : {})
  }
}

export function createBotDefaultTargetResolver(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    getSettings: () => Parameters<typeof botEffectiveLaunchOptions>[0]
    /** Also knows the holds not saved on their bot yet. */
    holdState?: ReturnType<typeof createBotAgentFallback>['holdState']
  }
) {
  return (record: AgentSessionRecord): StructuredAgentSessionTargetSelection | undefined => {
    const bot = deps.botOfRecord(record)
    if (!bot || bot.agent === record.provider || record.defaultSwitchDismissedAt !== undefined) {
      return undefined
    }
    const { sessionId } = record
    const hold = (deps.holdState ?? botFallbackHoldState)(bot, sessionId, record.provider)
    if (hold === 'held') {
      return undefined
    }
    const follows = isBotGroupMemberSession(sessionId)
      ? deps.groupMemberBotId?.(sessionId) === bot.id
      : // A fallback move leaves `chatAgent` as it was, so its released chat follows too.
        (bot.chatAgent === record.provider || hold === 'released') &&
        botHomeOfSession(bot, sessionId, deps.rootOfSession ?? ((id) => id)) === 'owner'
    return follows ? botDefaultTarget(bot, deps.getSettings()) : undefined
  }
}

/** As a new chat of this bot or app starts: the bot's pinned Permissions, else the Settings default. */
export function createConfiguredPermissionMode(deps: {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  getSettings: () => NewChatPermissionSettings
}) {
  return (agent: string, record: AgentSessionRecord): ConfiguredChatPermission => {
    const settings = deps.getSettings()
    const pinned = deps.botOfRecord(record)?.permissionMode
    return {
      mode: configuredChatPermissionMode(agent, pinned, settings),
      agentOverride:
        !pinned &&
        isTuiAgent(agent) &&
        hasTypedAgentPermission(settings) &&
        resolveAgentPermission(agent, settings).source === 'agent'
    }
  }
}

export function createBotProviderSwitchWiring(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome' | 'update' | 'agentChanges'>
    getSettings: () => Parameters<typeof botEffectiveLaunchOptions>[0] &
      NewChatPermissionSettings &
      SharedFallbackAgentsSettings
    onSessionObserved?: (record: AgentSessionRecord) => void
    lookAround?: BotAgentFallbackDeps['lookAround']
    isWorker?: BotAgentFallbackDeps['isWorker']
  }
) {
  const agentFallback = createBotAgentFallback({
    ...deps,
    chatDeleted: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(sessionId) ?? false,
    chatAgent: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.provider
  })
  return {
    usageLimitProviderFallback: agentFallback.fallback,
    onProviderSwitched: createBotProviderSwitchSync({
      ...deps,
      fallbackSwitched: agentFallback.switched
    }),
    resolveDefaultTargetSelection: createBotDefaultTargetResolver({
      ...deps,
      holdState: agentFallback.holdState
    }),
    configuredPermissionMode: createConfiguredPermissionMode(deps)
  }
}
