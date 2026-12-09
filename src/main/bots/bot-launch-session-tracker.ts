import type { Bot } from '../../shared/bot-types'
import { unpickedFastModeIsOff } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { botLaunchSeedOptions, sameBotLaunchSeed } from '../../shared/bots/bot-launch'
import type { BotSessionLaunchSnapshot } from '../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt-contract'
import { botChatLaunchDefaults, type BotLaunchSettings } from './bot-start-options'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { sessionHostMcpDelivered } from '../mcp-servers/session-host-mcp-delivery'
import {
  type createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated
} from '../mcp-servers/session-mcp-launch'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'

type LaunchTools = NonNullable<StructuredAgentSessionHostDeps['launchTools']>
type LaunchedToolsStore = ReturnType<typeof createSessionLaunchedToolsStore>

/** Projects a seed map with the same provider support filter and default fastMode normalization
 *  used across capture and comparison so both sides stay strictly apples-to-apples. */
function projectBotSeedForProvider(
  provider: string,
  raw: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  if (!raw) {
    return undefined
  }
  const supported = supportedStructuredSeedOptions(provider, raw)
  if (unpickedFastModeIsOff(provider) && supported.fastMode === 'false') {
    delete supported.fastMode
  }
  return Object.keys(supported).length > 0 ? supported : undefined
}

function selectLaunchKeys(
  options: Readonly<Record<string, string>> | undefined,
  keys: Iterable<string>
): Record<string, string> {
  const selected: Record<string, string> = {}
  for (const key of keys) {
    const value = options?.[key]
    if (value !== undefined) {
      selected[key] = value
    }
  }
  return selected
}

function projectStartupOptions(provider: string, options?: Readonly<Record<string, string>>) {
  return projectBotSeedForProvider(
    provider,
    selectLaunchKeys(botLaunchSeedOptions({ options }), STRUCTURED_LAUNCH_SEED_OPTION_IDS)
  )
}

/** Tracks the bot-owned launch seed each session actually started with so a later launch change retires it on the next turn. */
export function createBotLaunchSessionTracker(
  botById: (botId: string) => Bot | undefined,
  botByHome: (workspaceId: string) => Bot | null,
  settings: () => BotLaunchSettings = () => null
) {
  const active = new Map<
    string,
    { generation: string | null; snapshot: BotSessionLaunchSnapshot; startedFor?: string }
  >()

  const changed = (sessionId: string, inputId?: string): boolean => {
    const launch = active.get(sessionId)
    // Finish the input this child started for with its captured options before applying bot drift.
    if (!launch || (inputId !== undefined && inputId === launch.startedFor)) {
      return false
    }
    const { snapshot } = launch
    const bot = botById(snapshot.botId)
    if (!bot || bot.agent !== snapshot.provider) {
      return false
    }
    const revision = bot.launchRevision ?? 0
    if (revision > 0 && snapshot.appliedRevision >= revision) {
      return false
    }
    const own = supportedStructuredSeedOptions(bot.agent, botLaunchSeedOptions(bot.launch))
    const ownKeys = Object.keys(own)
    if (revision > 0) {
      // The bot's keys at capture can already reflect a newer save than the launched options.
      const defaults = botChatLaunchDefaults(settings, bot)
      if (ownKeys.length === 0 && Object.keys(defaults).length === 0) {
        return snapshot.hadExplicitBotLaunch || Object.keys(snapshot.actualLaunched).length > 0
      }
      return !sameBotLaunchSeed(
        snapshot.actualLaunched,
        projectBotSeedForProvider(bot.agent, defaults)
      )
    }
    if (ownKeys.length === 0) {
      return false
    }
    const keys = new Set([...snapshot.ownedKeys, ...ownKeys])
    return !sameBotLaunchSeed(
      selectLaunchKeys(snapshot.actualLaunched, keys),
      projectBotSeedForProvider(bot.agent, own)
    )
  }

  return {
    launchTools: (
      launchedTools: LaunchedToolsStore,
      botKey: (id: string) => string | null | undefined
    ): LaunchTools => ({
      captureBotLaunchSnapshot: (record, launchedOptions) => {
        const bot = botByHome(record.location.workspaceId)
        if (!bot || bot.agent !== record.provider) {
          return undefined
        }
        const ownedKeys = Object.keys(
          supportedStructuredSeedOptions(record.provider, botLaunchSeedOptions(bot.launch))
        )
        const actualLaunched = projectStartupOptions(record.provider, launchedOptions)
        const recordLaunched = projectStartupOptions(record.provider, record.options)
        return {
          botId: bot.id,
          provider: record.provider,
          // A queued turn can start with options from before the record applied this revision.
          appliedRevision: sameBotLaunchSeed(actualLaunched, recordLaunched)
            ? (record.botLaunchRevision ?? 0)
            : 0,
          hadExplicitBotLaunch: ownedKeys.length > 0,
          ownedKeys,
          actualLaunched: actualLaunched ?? {}
        }
      },
      noteLaunched: (sessionId, generation, snapshot, startedFor) => {
        if (snapshot) {
          active.set(sessionId, { generation, snapshot, startedFor })
        } else {
          active.delete(sessionId)
        }
      },
      releaseLaunchGeneration: (sessionId, generation) => {
        if (active.get(sessionId)?.generation === generation) {
          active.delete(sessionId)
        }
      },
      changed: async (id, inputId) => {
        if (changed(id, inputId)) {
          return true
        }
        const l = launchedTools.get(id)
        return l ? sessionLaunchToolsChanged(l, sessionHostMcpDelivered(id), botKey(id)) : false
      },
      outdated: (id, inputId) => {
        if (changed(id, inputId)) {
          return true
        }
        const l = launchedTools.get(id)
        return l !== undefined && sessionLaunchToolsOutdated(l)
      },
      hostChanges: async (id) => {
        const l = launchedTools.getWithServers(id)
        return l ? sessionHostMcpChanges(l, sessionHostMcpDelivered(id), botKey(id)) : new Map()
      }
    })
  }
}
