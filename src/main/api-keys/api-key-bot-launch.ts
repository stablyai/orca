/**
 * A bot launch's tools with the shared API keys that allow that bot (Settings > API keys) added where
 * its token goes. Only keys the user let into env and set to allow this bot: a launch has no one to
 * ask, so `ask` keys stay out. Only a bot launch comes here, so a terminal agent never gets a key. A
 * key store that can't be read launches the bot without keys rather than not at all.
 */
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { loadApiKeyAgentDeps } from './api-key-agent-host'

async function botLaunchKeyEnv(botId: string): Promise<Record<string, string>> {
  try {
    const deps = await loadApiKeyAgentDeps()
    if (!deps) {
      return {}
    }
    const { apiKeyEnvForBotLaunch } = await import('./api-key-env')
    return await apiKeyEnvForBotLaunch(deps, botId)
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
  botId: string
): Promise<SessionMcpTools> {
  return tools.withKeyEnv(await botLaunchKeyEnv(botId))
}
