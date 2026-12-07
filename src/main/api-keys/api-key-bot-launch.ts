/**
 * A bot launch's tools with the shared API keys that allow that bot (Settings > API keys) added where
 * its token goes: for each, a placeholder and a gateway address, never the value, under a grant that
 * holds until that launch ends (its start fails, or its agent stops in any way), the chat launches
 * again, the key stops allowing the bot, or 12 hours pass, whichever comes first. Only keys the user let
 * programs use and set to allow this bot:
 * a launch has no one to ask, so `ask` keys stay out. Only a bot launch comes here, so a terminal
 * agent never gets a grant. A key store that can't be read launches the bot without keys rather than
 * not at all.
 */
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { loadApiKeyAgentDeps } from './api-key-agent-host'
import type { ApiKeyGatewayPort } from './api-key-env'
import { botSessionGrantOwner } from './api-key-grants'

/** Set once a bot launch loaded the gateway; until then no bot holds a grant to end. */
let loadedGateway: ApiKeyGatewayPort | null = null

type BotLaunch = { botId: string; sessionId: string; fence: number }

async function botLaunchKeyEnv(launch: BotLaunch): Promise<Record<string, string>> {
  try {
    const deps = await loadApiKeyAgentDeps()
    if (!deps) {
      return {}
    }
    const [{ apiKeyEnvForBotLaunch }, { apiKeyGateway }] = await Promise.all([
      import('./api-key-env'),
      import('./api-key-gateway')
    ])
    loadedGateway = apiKeyGateway()
    return await apiKeyEnvForBotLaunch(deps, loadedGateway, launch)
  } catch (error) {
    // The error's name only: a message could carry anything.
    console.warn(
      '[bots] shared API keys could not be read for a launch',
      launch.botId,
      errorName(error)
    )
    return {}
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'error'
}

/** `launch.fence` is the fence of the launch these tools go to; its agent's stop reports the same. */
export async function withBotLaunchKeyEnv(
  tools: SessionMcpTools,
  launch: BotLaunch
): Promise<SessionMcpTools> {
  return tools.withKeyEnv(await botLaunchKeyEnv(launch))
}

/**
 * The tools a chat launches with: a bot's chat gets that bot's keys, a chat no bot launched gets the
 * tools unchanged. The reservation for this launch set `record.lease.runtimeFence`, which its
 * agent's stop reports.
 */
export async function withBotChatKeyEnv(
  tools: SessionMcpTools,
  bot: { id: string } | null,
  record: { sessionId: string; lease: { runtimeFence: number } }
): Promise<SessionMcpTools> {
  if (!bot) {
    return tools
  }
  return withBotLaunchKeyEnv(tools, {
    botId: bot.id,
    sessionId: record.sessionId,
    fence: record.lease.runtimeFence
  })
}

/**
 * A chat's launch ended: its start failed, or its agent stopped (died while starting, at rest or
 * mid-request, or was closed or stopped). The key grants that launch got end with it. An end of an
 * older launch reported after the chat launched again leaves the new launch's grants alone. A chat
 * no bot launched holds none, so nothing changes for it.
 */
export function endBotLaunchKeyGrants(stopped: { sessionId: string; fence: number }): void {
  loadedGateway?.grants.endLaunch(botSessionGrantOwner(stopped.sessionId), stopped.fence)
}
