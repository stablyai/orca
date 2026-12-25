import type { Bot } from '../../shared/bot-types'
import { BoundedMap } from '../../shared/collections/bounded-map'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated,
  sessionMcpLaunchTools
} from '../mcp-servers/session-mcp-launch'
import { sessionHostMcpDelivered } from '../mcp-servers/session-host-mcp-delivery'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import type { BotProjectRuntimeEnvStore } from './workspaces/bot-project-runtime-env'
import {
  getBotMcpWorkspaceKey,
  resolveBotAtRestHostMcpAccess
} from './workspaces/bot-project-session-context'

export function createBotSessionMcpWiring(deps: {
  botById: (botId: string) => Bot | undefined
  botOfRecord: (record: Pick<AgentSessionRecord, 'location'>) => Bot | null
  store: () => BotProjectRuntimeEnvStore
}): Required<
  Pick<
    StructuredAgentSessionRuntimeDeps,
    'resolveSessionToolServers' | 'resolveSessionAtRestHostMcpAccess' | 'launchTools'
  >
> {
  const launchedTools = createSessionLaunchedToolsStore()
  const launchedBotIds = new BoundedMap<string, string>({ maxEntries: 2_000 })
  const botKey = (id: string) => {
    const bot = deps.botById(launchedBotIds.get(id) ?? '')
    return bot ? getBotMcpWorkspaceKey(bot, deps.store()) : undefined
  }
  return {
    // Every session: a bot's own tools in its home, and the host's MCP servers where they're on.
    resolveSessionToolServers: async (record, launchDirectory, relays, spawnToken) => {
      const bot = deps.botOfRecord(record)
      const { tools, launched } = await sessionMcpLaunchTools(bot, record, launchDirectory, {
        relays,
        ...(spawnToken ? { spawnToken } : {}),
        isHostMcpEnabled: () => deps.botOfRecord(record)?.hostMcpServers === true,
        ...(bot ? { workspaceKey: getBotMcpWorkspaceKey(bot, deps.store()) } : {})
      })
      launchedTools.set(record.sessionId, launched)
      if (launched && bot) {
        launchedBotIds.set(record.sessionId, bot.id)
      } else {
        launchedBotIds.delete(record.sessionId)
      }
      return tools
    },
    resolveSessionAtRestHostMcpAccess: (record) =>
      resolveBotAtRestHostMcpAccess(
        deps.botOfRecord(record),
        record.location.workspaceId,
        deps.store()
      ),
    launchTools: {
      changed: async (id) => {
        const l = launchedTools.get(id)
        return l ? sessionLaunchToolsChanged(l, sessionHostMcpDelivered(id), botKey(id)) : false
      },
      outdated: (id) => {
        const l = launchedTools.get(id)
        return l !== undefined && sessionLaunchToolsOutdated(l)
      },
      hostChanges: async (id) => {
        const l = launchedTools.getWithServers(id)
        return l ? sessionHostMcpChanges(l, sessionHostMcpDelivered(id), botKey(id)) : new Map()
      }
    }
  }
}
