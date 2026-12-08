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

/** Whether the raw seed names any key the provider supports, before default normalization drops it.
 *  An explicit Fast off normalizes away, yet switching Fast on->off still has to be compared. */
function hasSupportedSeed(
  provider: string,
  raw: Readonly<Record<string, string>> | undefined
): boolean {
  return raw !== undefined && Object.keys(supportedStructuredSeedOptions(provider, raw)).length > 0
}

/** Tracks the bot-owned launch seed each session actually started with so a later launch change retires it on the next turn. */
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
    const raw = botLaunchSeedOptions(bot.launch)
    if (!hasSupportedSeed(entry.provider, raw)) {
      return false
    }
    const currentSeed = projectBotSeedForProvider(entry.provider, raw) ?? {}
    return !sameBotLaunchSeed(entry.seed, currentSeed)
  }

  return {
    launchTools: (
      launchedTools: LaunchedToolsStore,
      botKey: (id: string) => string | null | undefined
    ): LaunchTools => ({
      captureBotLaunchSeed: (record, launchedOptions) => {
        const bot = botByHome(record.location.workspaceId)
        if (!bot || bot.agent !== record.provider) {
          return undefined
        }
        // The bot-owned key range is fixed before default normalization: an explicit Fast off still
        // names a key the bot owns, and the snapshot must keep what this attempt actually launched
        // with even if the bot has since saved a different value.
        const ownedKeys = Object.keys(
          supportedStructuredSeedOptions(record.provider, botLaunchSeedOptions(bot.launch))
        )
        if (ownedKeys.length === 0) {
          return {}
        }
        const actual = supportedStructuredSeedOptions(
          record.provider,
          botLaunchSeedOptions({ options: launchedOptions })
        )
        const adopted: Record<string, string> = {}
        for (const key of ownedKeys) {
          if (key in actual) {
            adopted[key] = actual[key]
          }
        }
        return projectBotSeedForProvider(record.provider, adopted) ?? {}
      },
      noteLaunched: ({ sessionId, provider, location, botLaunchSeed }) => {
        const bot = botByHome(location.workspaceId)
        if (!bot) {
          launched.delete(sessionId)
          return
        }
        launched.set(sessionId, {
          botId: bot.id,
          provider,
          seed: projectBotSeedForProvider(provider, botLaunchSeed) ?? {}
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
