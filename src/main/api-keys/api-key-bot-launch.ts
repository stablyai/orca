/**
 * A bot launch's tools with the shared API keys that allow that bot (Settings > API keys) added where
 * its token goes: for each, a placeholder and a gateway address, never the value, under a grant that
 * holds until the chat's next launch ends it, the key stops allowing the bot, or 12 hours pass,
 * whichever comes first. Only keys the user let programs use and set to allow this bot:
 * a launch has no one to ask, so `ask` keys stay out. Only a bot launch comes here, so a terminal
 * agent never gets a grant. A key store that can't be read launches the bot without keys rather than
 * not at all.
 */
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { loadApiKeyAgentDeps } from './api-key-agent-host'

async function botLaunchKeyEnv(botId: string, sessionId: string): Promise<Record<string, string>> {
  try {
    const deps = await loadApiKeyAgentDeps()
    if (!deps) {
      return {}
    }
    const [{ apiKeyEnvForBotLaunch }, { apiKeyGateway }] = await Promise.all([
      import('./api-key-env'),
      import('./api-key-gateway')
    ])
    return await apiKeyEnvForBotLaunch(deps, apiKeyGateway(), { botId, sessionId })
  } catch (error) {
    // The error's name only: a message could carry anything.
    console.warn('[bots] shared API keys could not be read for a launch', botId, errorName(error))
    return {}
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'error'
}

export async function withBotLaunchKeyEnv(
  tools: SessionMcpTools,
  launch: { botId: string; sessionId: string }
): Promise<SessionMcpTools> {
  return tools.withKeyEnv(await botLaunchKeyEnv(launch.botId, launch.sessionId))
}
