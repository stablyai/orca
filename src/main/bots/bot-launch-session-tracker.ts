import type { Bot } from '../../shared/bot-types'
import { unpickedFastModeIsOff } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { botLaunchSeedOptions, sameBotLaunchSeed } from '../../shared/bots/bot-launch'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { sessionHostMcpDelivered } from '../mcp-servers/session-host-mcp-delivery'
import {
  type createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated
} from '../mcp-servers/session-mcp-launch'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'

type LaunchTools = NonNullable<StructuredAgentSessionHostDeps['launchTools']>
type LaunchedToolsStore = ReturnType<typeof createSessionLaunchedToolsStore>

/** On providers where unpicked fastMode defaults to 'false' (e.g. Claude), treat absent and 'false'
 *  identically so synthesized send/startup defaults never cause an apples-to-oranges restart loop. */
function normalizeLaunchSeedForProvider(
  provider: string,
  seed: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, string>> {
  if (!seed) {
    return {}
  }
  if (unpickedFastModeIsOff(provider) && seed.fastMode === 'false') {
    const { fastMode: _fastMode, ...rest } = seed
    return rest
  }
  return seed
}

/** Tracks the bot launch seed each session actually started with so a later launch change retires it on the next turn. */
export function createBotLaunchSessionTracker(
  botById: (botId: string) => Bot | undefined,
  botByHome: (workspaceId: string) => Bot | null
) {
  const launched = new BoundedMap<
    string,
    { botId: string; provider: string; seed: Readonly<Record<string, string>> }
  >({ maxEntries: 2_000 })

  const changed = (sessionId: string): boolean => {
    const entry = launched.get(sessionId)
    if (!entry) {
      return false
    }
    const bot = botById(entry.botId)
    if (!bot || bot.agent !== entry.provider) {
      return false
    }
    const rawSeed = botLaunchSeedOptions(bot.launch)
    if (rawSeed === undefined) {
      return false
    }
    const currentSeed = normalizeLaunchSeedForProvider(entry.provider, rawSeed)
    return !sameBotLaunchSeed(entry.seed, currentSeed)
  }

  return {
    launchTools: (
      launchedTools: LaunchedToolsStore,
      botKey: (id: string) => string | null | undefined
    ): LaunchTools => ({
      noteLaunched: ({ sessionId, provider, location, options }) => {
        const bot = botByHome(location.workspaceId)
        if (!bot) {
          launched.delete(sessionId)
          return
        }
        launched.set(sessionId, {
          botId: bot.id,
          provider,
          seed: normalizeLaunchSeedForProvider(provider, botLaunchSeedOptions({ options }))
        })
      },
      changed: async (id) => {
        if (changed(id)) {
          return true
        }
        const l = launchedTools.get(id)
        return l ? sessionLaunchToolsChanged(l, sessionHostMcpDelivered(id), botKey(id)) : false
      },
      outdated: (id) => {
        if (changed(id)) {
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
