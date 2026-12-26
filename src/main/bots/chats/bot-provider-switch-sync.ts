// Syncs a bot's default agent and launch options when the owner's Home Chat switches harness.
import type { ConfiguredChatPermission } from '../../../shared/agent-launch/permissions/agent-chat-switch-permission'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import {
  hasTypedAgentPermission,
  resolveAgentPermission
} from '../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { isBotAgent, type Bot, type BotAgent } from '../../../shared/bot-types'
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { botLaunchFromChoices, BotLaunchSchema } from '../../../shared/bots/chats/bot-launch'
import {
  botModelRelaySlotOfRun,
  type RelaySlot,
  type RelaySlotSetup
} from '../../../shared/bots/bot-model-relay'
import {
  botHasModelRelayChain,
  botModelRelayMatchedSlot
} from '../../../shared/bots/bot-model-relay-match'
import type { ModelRelayOverride } from '../../../shared/bots/bot-model-relay-state'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionCaller } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type {
  ProviderSwitchSource,
  ProviderSwitchedHook
} from '../../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import type { BotController } from '../core/bot-controller'
import { botHomeFolder } from '../workspaces/bot-home'
import { getBotModelRelayController } from '../bot-model-relay-registry'
import { linkBotOwnSkills } from '../skills/bot-own-skills'
import { botEffectiveLaunchOptions } from './bot-start-options'
import {
  configuredChatPermissionMode,
  type NewChatPermissionSettings
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type BotProviderSwitchSyncOptions = {
  rootOfSession?: (sessionId: string) => string
  platform?: NodeJS.Platform
  /** The relay controller's current effective setup; absent keeps the primary always. */
  relaySetup?: (bot: Bot) => { setup: RelaySlotSetup; activeSlot: RelaySlot } | undefined
  /** Active composer temporary override for a bot's owner Home Chat, if any. */
  relayOverride?: (bot: Bot) => ModelRelayOverride | undefined
  /** Syncs relay activeSlot or temporary override from a composer pick in the owner Home Chat. */
  observeRelayHomeRun?: (
    botId: string,
    sessionId: string,
    run: { agent: BotAgent; options?: Readonly<Record<string, string>> }
  ) => Promise<'matched' | 'override' | 'unmanaged'> | void
}

export function createBotProviderSwitchSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'>
    onSessionObserved?: (record: AgentSessionRecord) => void
  }
) {
  const sync: ProviderSwitchedHook = async (
    record: AgentSessionRecord,
    _previousProvider?: string,
    typedBy?: AgentJournalMessageItem['typedBy'],
    source?: ProviderSwitchSource
  ): Promise<void> => {
    deps.onSessionObserved?.(record)
    const bot = deps.botOfRecord(record)
    if (!bot || !isBotAgent(record.provider)) {
      return
    }
    if (source === 'model-relay') {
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
    // When a bot has a relay chain, composer picks sync relay state (or record a temporary
    // override) and never overwrite Model 1.
    if (botHasModelRelayChain(bot, deps.relaySetup?.(bot)?.activeSlot)) {
      await deps.observeRelayHomeRun?.(bot.id, record.sessionId, {
        agent: record.provider,
        options: record.options
      })
      await deps.bots.setHome(bot.id, 'owner', {
        sessionId: record.sessionId,
        agent: record.provider,
        onlyIfSameHomeRoot: rootOf
      })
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
  sync.isOwnerHomeSwitch = (r, t, tb) => {
    const b = deps.botOfRecord(r)
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    const other =
      tb && tb.by !== 'host' && (tb.own === false || (tb.own !== true && !!b?.shares?.length))
    return Boolean(
      b && isBotAgent(t) && !other && botHomeOfSession(b, r.sessionId, rootOf) === 'owner'
    )
  }
  return sync
}

export function createBotSessionChoiceSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
  }
) {
  return async (
    record: AgentSessionRecord,
    kind: 'options' | 'target-selection',
    callerKey?: string,
    caller?: Pick<StructuredAgentSessionCaller, 'callerKey' | 'typedBy' | 'isBotShareCaller'>
  ): Promise<void> => {
    const bot = deps.botOfRecord(record)
    if (!bot) {
      return
    }
    if (caller?.isBotShareCaller) {
      return
    }
    const typedBy = caller?.typedBy
    if (
      typedBy &&
      typedBy.by !== 'host' &&
      (typedBy.own === false || (typedBy.own !== true && (bot.shares?.length ?? 0) > 0))
    ) {
      return
    }
    if (!typedBy && callerKey?.startsWith('paired-device:') && (bot.shares?.length ?? 0) > 0) {
      return
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    if (botHomeOfSession(bot, record.sessionId, rootOf) !== 'owner') {
      return
    }
    if (!botHasModelRelayChain(bot, deps.relaySetup?.(bot)?.activeSlot)) {
      return
    }
    if (kind === 'target-selection' && record.stagedTargetSelection) {
      const staged = record.stagedTargetSelection
      if (!isBotAgent(staged.agent)) {
        return
      }
      await deps.observeRelayHomeRun?.(bot.id, record.sessionId, {
        agent: staged.agent,
        options: staged.options
      })
      return
    }
    if (!isBotAgent(record.provider)) {
      return
    }
    await deps.observeRelayHomeRun?.(bot.id, record.sessionId, {
      agent: record.provider,
      options: record.options
    })
  }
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
  }
) {
  return (record: AgentSessionRecord): StructuredAgentSessionTargetSelection | undefined => {
    const bot = deps.botOfRecord(record)
    if (!bot) {
      return undefined
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    const override = deps.relayOverride?.(bot)
    if (override && rootOf(record.sessionId) === rootOf(override.sessionId)) {
      return undefined
    }
    const relay = deps.relaySetup?.(bot)
    if (relay) {
      const setup = relay.setup
      const matchedSlot = bot.modelRelay
        ? botModelRelayMatchedSlot(bot, { agent: record.provider, options: record.options })
        : relay.activeSlot
      const recordSlot =
        matchedSlot ??
        (bot.modelRelay ? botModelRelaySlotOfRun(bot, record, relay.activeSlot) : relay.activeSlot)
      const differs =
        matchedSlot !== relay.activeSlot &&
        (record.provider !== setup.agent ||
          (setup.launch?.model ?? undefined) !== (record.options?.model ?? undefined) ||
          (setup.launch?.options?.effort !== undefined &&
            record.options?.effort !== undefined &&
            setup.launch.options.effort !== record.options.effort))
      if (differs && (relay.activeSlot !== 1 || recordSlot !== 1)) {
        const setupBot: Pick<Bot, 'agent' | 'launch'> = setup.launch
          ? { agent: setup.agent, launch: setup.launch }
          : { agent: setup.agent }
        return botDefaultTarget(setupBot, deps.getSettings())
      }
      // Already on the backup in use: following the bot's own agent below would undo it each send.
      if (relay.activeSlot !== 1) {
        return undefined
      }
    }
    if (
      bot.chatAgent === undefined ||
      bot.chatAgent !== record.provider ||
      bot.chatAgent === bot.agent ||
      record.defaultSwitchDismissedAt !== undefined
    ) {
      return undefined
    }
    if (botHomeOfSession(bot, record.sessionId, rootOf) !== 'owner') {
      return undefined
    }
    return botDefaultTarget(bot, deps.getSettings())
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
    bots: Pick<BotController, 'setHome'>
    getSettings: () => Parameters<typeof botEffectiveLaunchOptions>[0] & NewChatPermissionSettings
    onSessionObserved?: (record: AgentSessionRecord) => void
  }
) {
  const wiredDeps: typeof deps = {
    relaySetup: (bot) => getBotModelRelayController()?.effectiveSetup(bot),
    relayOverride: (bot) => getBotModelRelayController()?.readState(bot.id).override,
    observeRelayHomeRun: (botId, sessionId, run) =>
      getBotModelRelayController()?.observeOwnerHomeRun(botId, sessionId, run),
    ...deps
  }
  return {
    onProviderSwitched: createBotProviderSwitchSync(wiredDeps),
    onSessionChoiceChanged: createBotSessionChoiceSync(wiredDeps),
    resolveDefaultTargetSelection: createBotDefaultTargetResolver(wiredDeps),
    configuredPermissionMode: createConfiguredPermissionMode(wiredDeps)
  }
}
