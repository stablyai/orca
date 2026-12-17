import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type { Bot } from '../../../shared/bot-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { Repo } from '../../../shared/repository/repo-types'
import type { StructuredAgentSessionRuntimeDeps } from '../../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { botHomeFolder } from '../workspaces/bot-home'
import type { BotProjectRuntimeEnvStore } from '../workspaces/bot-project-runtime-env'
import { getBotMcpWorkspaceKey } from '../workspaces/bot-project-session-context'
import {
  type createSessionLaunchedToolsStore,
  sessionMcpLaunchTools
} from '../../mcp-servers/session-mcp-launch'

type ResolveSessionToolServers = NonNullable<
  StructuredAgentSessionRuntimeDeps['resolveSessionToolServers']
>

export function createBotSessionToolServerResolver(deps: {
  store: () => { getRepos: () => readonly Repo[] } & BotProjectRuntimeEnvStore
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  botById: (botId: string) => Bot | undefined
  workerBotId?: (sessionId: string) => string | null
  launchedTools: ReturnType<typeof createSessionLaunchedToolsStore>
  launchedBotIds: BoundedMap<string, string>
}): ResolveSessionToolServers {
  return async (record, launchDirectory, relays, spawnToken) => {
    // A worker's Dispatch ancestry names its bot; the folder lookup is the fallback for bot chats.
    const bot =
      deps.botById(deps.workerBotId?.(record.sessionId) ?? '') ?? deps.botOfRecord(record) ?? null
    const { tools, launched } = await sessionMcpLaunchTools(bot, record, launchDirectory, {
      relays,
      ...(spawnToken ? { spawnToken } : {}),
      ...(bot
        ? {
            botFolder: botHomeFolder(bot),
            workspaceKey: getBotMcpWorkspaceKey(bot, deps.store())
          }
        : {}),
      isHostMcpEnabled: () =>
        (bot ? deps.botById(bot.id) : deps.botOfRecord(record))?.hostMcpServers === true
    })
    deps.launchedTools.set(record.sessionId, launched)
    if (launched && bot) {
      deps.launchedBotIds.set(record.sessionId, bot.id)
    } else {
      deps.launchedBotIds.delete(record.sessionId)
    }
    return tools
  }
}
