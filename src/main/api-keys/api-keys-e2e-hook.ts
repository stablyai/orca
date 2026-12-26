/**
 * E2E builds only: lets a spec see the env a bot's launch would get, without starting a bot chat,
 * which would launch a real agent. It goes through the same `SessionMcpTools.for` and
 * `withBotLaunchKeyEnv` a bot launch does, with a stand-in relay. Production bundles never load this
 * file: its only import sits behind `import.meta.env.MODE === 'e2e'`.
 */
import { SessionMcpTools, withSessionMcpToolsEnv } from '../mcp-servers/session-mcp-tools'
import { withBotLaunchKeyEnv } from './api-key-bot-launch'

export type ApiKeysE2eBotLaunchEnv = (launch: { botId: string; agent: string }) => Promise<{
  env: Record<string, string>
  commandEnv: Record<string, string>
}>

const relay = {
  grant: async () => ({
    origin: 'http://127.0.0.1:9',
    token: 'e2e-relay-token'
  })
}

export function installApiKeysE2eHook(): void {
  // Each call stands for a new launch, so it gets the next launch fence, as a real relaunch would.
  let fence = 0
  const botLaunchEnv: ApiKeysE2eBotLaunchEnv = async ({ botId, agent }) => {
    const tools = await SessionMcpTools.for(
      relay,
      { bot: { botId, folder: '/nonexistent-e2e-bot-home' }, agent },
      {}
    )
    const launched = await withBotLaunchKeyEnv(tools, {
      botId,
      sessionId: `e2e-${botId}-${agent}`,
      fence: ++fence
    })
    return {
      env: withSessionMcpToolsEnv({}, launched),
      commandEnv: { ...launched.commandEnv }
    }
  }
  Object.assign(globalThis, { __orcaE2eApiKeysBotLaunchEnv: botLaunchEnv })
}
