// Syncs a bot's default agent and launch options when the owner's Home Chat switches harness.
import { isBotAgent, type Bot } from '../../shared/bot-types'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botLaunchFromChoices, BotLaunchSchema } from '../../shared/bots/bot-launch'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ProviderSwitchSource } from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import type { BotController } from './bot-controller'
import { botHomeFolder } from './bot-home'
import { linkBotOwnSkills } from './bot-own-skills'
import { botEffectiveLaunchOptions } from './bot-start-options'
import {
  isAgentChatPermissionChoice,
  isPermissionModeNarrowerThan,
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  resolveConfiguredChatPermissionForSettings,
  type ConfiguredChatPermission,
  type NewChatPermissionSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type BotProviderSwitchSyncOptions = {
  rootOfSession?: (sessionId: string) => string
  platform?: NodeJS.Platform
}

export function createBotProviderSwitchSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'> & Partial<Pick<BotController, 'setHomePermissionFollowed'>>
    getSettings: () => NewChatPermissionSettings
    onSessionObserved?: (record: AgentSessionRecord) => void
  }
) {
  return async (
    record: AgentSessionRecord,
    _previousProvider?: string,
    typedBy?: AgentJournalMessageItem['typedBy'],
    source?: ProviderSwitchSource,
    permissionModeAssignedByHost?: boolean
  ): Promise<void> => {
    deps.onSessionObserved?.(record)
    const bot = deps.botOfRecord(record)
    if (!bot || !isBotAgent(record.provider)) {
      return
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    const homeOf = botHomeOfSession(bot, record.sessionId, rootOf)
    const settingsMode = newChatPermissionModeForSettings(record.provider, deps.getSettings())
    // A switch-capped Home stays below the target agent's Settings mode; stop auto-following so
    // startup or Settings sync does not silently widen it back to the broader override.
    const switchCapped =
      permissionModeAssignedByHost === true &&
      isAgentChatPermissionChoice(record.permissionMode) &&
      settingsMode !== null &&
      isPermissionModeNarrowerThan(record.permissionMode, settingsMode)
    const switchedFollowMode =
      !bot.permissionMode && bot.homePermissionFollowed?.[record.sessionId] !== 'picked'
        ? permissionModeAssignedByHost === false || switchCapped
          ? ('picked' as const)
          : permissionModeAssignedByHost === true &&
              isAgentChatPermissionChoice(record.permissionMode)
            ? record.permissionMode
            : undefined
        : undefined
    const persistHomeFollowOnly = async (): Promise<void> => {
      if (homeOf !== null && switchedFollowMode && deps.bots.setHomePermissionFollowed) {
        await deps.bots.setHomePermissionFollowed(
          new Map([[bot.id, { entries: { [record.sessionId]: switchedFollowMode } }]])
        )
      }
    }
    if (source === 'default-follow') {
      if (homeOf !== 'owner') {
        await persistHomeFollowOnly()
        return
      }
      await deps.bots.setHome(bot.id, 'owner', {
        sessionId: record.sessionId,
        agent: record.provider,
        onlyIfSameHomeRoot: rootOf,
        ...(switchedFollowMode ? { followedMode: switchedFollowMode } : {})
      })
      return
    }
    if (
      typedBy &&
      typedBy.by !== 'host' &&
      (typedBy.own === false || (typedBy.own !== true && (bot.shares?.length ?? 0) > 0))
    ) {
      await persistHomeFollowOnly()
      return
    }
    if (homeOf !== 'owner') {
      await persistHomeFollowOnly()
      return
    }
    const parsedLaunch = botLaunchFromChoices({ options: record.options })
    const launch =
      parsedLaunch && BotLaunchSchema.safeParse(parsedLaunch).success ? parsedLaunch : null
    const updated = await deps.bots.setHome(
      bot.id,
      'owner',
      {
        sessionId: record.sessionId,
        agent: record.provider,
        ...(switchedFollowMode ? { followedMode: switchedFollowMode } : {})
      },
      { agent: record.provider, launch }
    )
    await linkBotOwnSkills(botHomeFolder(updated), {
      agent: record.provider,
      ...(deps.platform ? { platform: deps.platform } : {})
    }).catch((error: unknown) => {
      console.warn("[bots] the bot's own skills could not be linked", updated.id, error)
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
    if (
      !bot ||
      bot.chatAgent === undefined ||
      bot.chatAgent !== record.provider ||
      bot.chatAgent === bot.agent ||
      record.defaultSwitchDismissedAt !== undefined
    ) {
      return undefined
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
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
  return (agent: string, record: AgentSessionRecord): ConfiguredChatPermission | null => {
    const pinned = deps.botOfRecord(record)?.permissionMode
    if (pinned) {
      const mode = newChatPermissionMode(agent, pinned)
      return mode ? { mode, agentOverride: false } : null
    }
    return resolveConfiguredChatPermissionForSettings(agent, deps.getSettings())
  }
}

export function createBotProviderSwitchWiring(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'> & Partial<Pick<BotController, 'setHomePermissionFollowed'>>
    getSettings: () => Parameters<typeof botEffectiveLaunchOptions>[0] & NewChatPermissionSettings
    onSessionObserved?: (record: AgentSessionRecord) => void
  }
) {
  return {
    onProviderSwitched: createBotProviderSwitchSync(deps),
    resolveDefaultTargetSelection: createBotDefaultTargetResolver(deps),
    configuredPermissionMode: createConfiguredPermissionMode(deps)
  }
}
