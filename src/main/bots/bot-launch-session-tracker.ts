import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../shared/bot-types'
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

/** Tracks the bot launch seed each session started with so a later launch change retires it on the next turn. */
export function createBotLaunchSessionTracker(botById: (botId: string) => Bot | undefined) {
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
    const currentSeed = botLaunchSeedOptions(bot.launch)
    return currentSeed !== undefined && !sameBotLaunchSeed(entry.seed, currentSeed)
  }

  return {
    record: (
      bot: Pick<Bot, 'id' | 'launch'>,
      record: Pick<AgentSessionRecord, 'sessionId' | 'provider'>
    ) => {
      launched.set(record.sessionId, {
        botId: bot.id,
        provider: record.provider,
        seed: botLaunchSeedOptions(bot.launch) ?? {}
      })
    },
    launchTools: (
      launchedTools: LaunchedToolsStore,
      botKey: (id: string) => string | null | undefined
    ): LaunchTools => ({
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
