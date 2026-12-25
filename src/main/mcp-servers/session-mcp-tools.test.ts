import { describe, expect, it } from 'vitest'
import type { BotToolServer } from '../../shared/bot-tools'
import { SessionMcpTools, withSessionMcpToolsEnv } from './session-mcp-tools'

const relay = {
  grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'token', identity: 'identity' })
}
const calendar: BotToolServer = {
  name: 'calendar',
  url: 'https://calendar.example/mcp',
  transport: 'http',
  credential: 'calendar-credential'
}

describe('a launch bound to this run of Orca', () => {
  it('holds only while a relay token reaches the agent, and strips token and NO_PROXY when shadowed', async () => {
    const host = { folder: '/tmp/host-list', servers: [calendar] }
    const codex = await SessionMcpTools.for(relay, { bot: null, agent: 'codex' }, { host })
    expect(codex.appBound).toBe(true)
    expect(codex.beside(['calendar']).tools.appBound).toBe(false)

    // Env-referencing agents (Claude, Pi) carry ORCA_MCP_TOKEN in env; shadowing must strip it too.
    const claude = await SessionMcpTools.for(relay, { bot: null, agent: 'claude' }, { host })
    expect(claude.appBound).toBe(true)
    expect(claude.env).toEqual({ ORCA_MCP_TOKEN: 'token' })
    expect(claude.relayed).toBe(true)
    const shadowed = claude.beside(['calendar']).tools
    expect(shadowed.appBound).toBe(false)
    expect(shadowed.env).toEqual({})
    expect(shadowed.commandEnv).toEqual({})
    expect(shadowed.relayed).toBe(false)
    expect(withSessionMcpToolsEnv({ PATH: '/usr/bin' }, shadowed)).toEqual({ PATH: '/usr/bin' })

    // A bot keeps its runtime identity key even when every host server is shadowed.
    const bot = { botId: 'scout', folder: '/tmp/scout' }
    const botClaude = await SessionMcpTools.for(relay, { bot, agent: 'claude' }, { host })
    const botShadowed = botClaude.beside(['calendar']).tools
    expect(botShadowed.appBound).toBe(true)
    expect(botShadowed.env).toEqual({ ORCA_BOT_TOOLS_TOKEN: 'identity' })
    expect(botShadowed.relayed).toBe(false)
    expect(SessionMcpTools.none.appBound).toBe(false)
  })
})

describe('a bot launch', () => {
  const keys = { origin: 'http://127.0.0.1:1', token: 'relay-key', identity: 'identity-key' }
  const botRelay = { grant: async () => keys }
  const bot = { botId: 'scout', folder: '/tmp/scout' }

  it.each(['claude', 'pi', 'codex', 'opencode', 'antigravity', 'cursor'])(
    'gives %s commands only the identity key, and its MCP config the relay key',
    async (agent) => {
      const tools = await SessionMcpTools.for(botRelay, { bot, agent }, { own: [calendar] })
      expect({ ...tools.env, ...tools.commandEnv }).toEqual({
        ORCA_BOT_TOOLS_TOKEN: 'identity-key'
      })
      expect(tools.servers.map((server) => 'url' in server && server.headers)).toEqual([
        { authorization: 'Bearer relay-key' }
      ])
    }
  )

  it('names the relay key by its variable only for servers sent on argv', async () => {
    const tools = await SessionMcpTools.for(botRelay, { bot, agent: 'claude' }, { own: [calendar] })
    const argv = tools.namingRelayKeyInEnv()
    expect(argv.env).toEqual({ ORCA_BOT_TOOLS_TOKEN: 'relay-key' })
    expect(argv.servers.map((server) => 'url' in server && server.headers)).toEqual([
      { authorization: 'Bearer ${ORCA_BOT_TOOLS_TOKEN}' }
    ])
  })
})
