// Syncs a bot's default agent and launch options when the owner's Home Chat switches harness.
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { findAgentCopy, type AgentCopySettings } from '#shared/agent-launch/catalog/agent-copies'
import { savableChatPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  copySwitchPermission,
  type ConfiguredChatPermission
} from '../../../shared/agent-launch/permissions/agent-chat-switch-permission'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import {
  hasTypedAgentPermission,
  resolveAgentPermission
} from '../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { isBotAgent, type Bot } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeSwitchKey } from '#shared/bots/settings/bot-agent-setup'
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { botLaunchFromChoices, BotLaunchSchema } from '../../../shared/bots/chats/bot-launch'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  ProviderSwitchSource,
  ProviderSwitchedHook
} from '../../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import type { BotController } from '../core/bot-controller'
import { botHomeFolder } from '../workspaces/bot-home'
import { linkBotOwnSkills } from '../skills/bot-own-skills'
import { botEffectiveLaunchOptions } from './bot-start-options'
import {
  configuredChatPermissionMode,
  type NewChatPermissionSettings
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type BotSwitchPermissionSettings = NewChatPermissionSettings &
  Pick<AgentCopySettings, 'agentCopies'>

export type BotProviderSwitchSyncOptions = {
  rootOfSession?: (sessionId: string) => string
  /** The bot whose current group seat this session is; undefined once it left. */
  groupMemberBotId?: (sessionId: string) => string | undefined
  platform?: NodeJS.Platform
}

export function createBotProviderSwitchSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'>
    getSettings?: () => Pick<AgentCopySettings, 'agentCopies'>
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
    const copyId = agentCopyForAgent(record.agentCopy, record.provider)
    const updated = await deps.bots.setHome(
      bot.id,
      'owner',
      { sessionId: record.sessionId, agent: record.provider },
      {
        agent: record.provider,
        launch,
        agentCopy: copyId ? findAgentCopy(deps.getSettings?.(), copyId)?.id : undefined
      }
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
  }
) {
  return (record: AgentSessionRecord): StructuredAgentSessionTargetSelection | undefined => {
    const bot = deps.botOfRecord(record)
    if (!bot || bot.agent === record.provider || record.defaultSwitchDismissedAt !== undefined) {
      return undefined
    }
    const { sessionId } = record
    const follows = isBotGroupMemberSession(sessionId)
      ? deps.groupMemberBotId?.(sessionId) === bot.id
      : bot.chatAgent === record.provider &&
        botHomeOfSession(bot, sessionId, deps.rootOfSession ?? ((id) => id)) === 'owner'
    return follows ? botDefaultTarget(bot, deps.getSettings()) : undefined
  }
}

/** A copy must respect both the bot pin and any explicit permission on the target agent. */
export function createConfiguredPermissionMode(deps: {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  getSettings: () => BotSwitchPermissionSettings
}) {
  return (agent: string, record: AgentSessionRecord): ConfiguredChatPermission => {
    const settings = deps.getSettings()
    const pinned = deps.botOfRecord(record)?.permissionMode
    const configured = configuredChatPermissionMode(agent, pinned, settings)
    const resolved =
      isTuiAgent(agent) && hasTypedAgentPermission(settings)
        ? resolveAgentPermission(agent, settings)
        : undefined
    const override = resolved?.source === 'agent' ? resolved.choice : undefined
    const support = record.agentCopy && savableChatPermissionModes(agent)
    if (!support) {
      return { mode: configured, agentOverride: !pinned && override !== undefined }
    }
    const copyId = agentCopyForAgent(record.agentCopy, agent)
    const permission = copyId && findAgentCopy(settings, copyId)?.permission
    const cap = copySwitchPermission(support, permission, pinned, override)
    return { mode: cap ?? configured, agentOverride: cap !== undefined }
  }
}

export function createBotProviderSwitchWiring(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'>
    getSettings: () => Parameters<typeof botEffectiveLaunchOptions>[0] & BotSwitchPermissionSettings
    onSessionObserved?: (record: AgentSessionRecord) => void
  }
) {
  return {
    onProviderSwitched: createBotProviderSwitchSync(deps),
    resolveDefaultTargetSelection: createBotDefaultTargetResolver(deps),
    configuredPermissionMode: createConfiguredPermissionMode(deps)
  }
}
