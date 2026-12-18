import { describe, expect, it } from 'vitest'
import type { BotToolServer } from '../../shared/bot-tools'
import { SessionMcpTools, withSessionMcpToolsEnv } from './session-mcp-tools'

const relay = { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'token' }) }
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

    // A bot keeps its runtime identity token even when every host server is shadowed.
    const bot = { botId: 'scout', folder: '/tmp/scout' }
    const botClaude = await SessionMcpTools.for(relay, { bot, agent: 'claude' }, { host })
    const botShadowed = botClaude.beside(['calendar']).tools
    expect(botShadowed.appBound).toBe(true)
    expect(botShadowed.env).toEqual({ ORCA_BOT_TOOLS_TOKEN: 'token' })
    expect(botShadowed.relayed).toBe(false)
    expect(SessionMcpTools.none.appBound).toBe(false)
  })

  it('routes all Antigravity HTTP and shared servers through the relay with array-items normalization only', async () => {
    const publicHttp: BotToolServer = {
      name: 'docs',
      url: 'https://docs.example/mcp',
      transport: 'http'
    }
    const sharedCmd: BotToolServer = {
      name: 'git',
      command: 'git-mcp',
      args: []
    }
    const host = {
      folder: '/tmp/host-list',
      servers: [calendar, publicHttp, sharedCmd],
      sharedProcesses: new Map([['git', 'shared-git-id']])
    }

    const agy = await SessionMcpTools.for(relay, { bot: null, agent: 'antigravity' }, { host })
    expect(agy.relayed).toBe(true)
    expect(agy.servers).toEqual([
      {
        name: 'calendar',
        url: 'http://127.0.0.1:1/mcp-servers/calendar-credential/mcp?normalize=array-items',
        transport: 'http',
        headers: { authorization: 'Bearer token' }
      },
      // Remote HTTP servers without an Orca credential stay direct so agent-managed sign-in works.
      publicHttp,
      {
        name: 'git',
        url: 'http://127.0.0.1:1/mcp-processes/shared-git-id/mcp?normalize=array-items',
        transport: 'http',
        headers: { authorization: 'Bearer token' }
      }
    ])

    // Other agents keep direct public HTTP URLs and omit ?normalize=array-items.
    const claude = await SessionMcpTools.for(relay, { bot: null, agent: 'claude' }, { host })
    expect(claude.servers).toEqual([
      {
        name: 'calendar',
        url: 'http://127.0.0.1:1/mcp-servers/calendar-credential/mcp',
        transport: 'http',
        headers: { authorization: 'Bearer ${ORCA_MCP_TOKEN}' }
      },
      publicHttp,
      {
        name: 'git',
        url: 'http://127.0.0.1:1/mcp-processes/shared-git-id/mcp',
        transport: 'http',
        headers: { authorization: 'Bearer ${ORCA_MCP_TOKEN}' }
      }
    ])
  })
})

describe('withKeyEnv', () => {
  const keys = { WEATHER_KEY: 'sk-weather-value-0001' }
  const bot = { botId: 'scout', folder: '/tmp/scout' }

  it("adds a bot's keys beside its token in the CLI's env", async () => {
    const tools = (await SessionMcpTools.for(relay, { bot, agent: 'claude' }, {})).withKeyEnv(keys)
    expect(tools.env).toEqual({ ...keys, ORCA_BOT_TOOLS_TOKEN: 'token' })
    expect(tools.commandEnv).toEqual({})
    expect(tools.relayed).toBe(true)
  })

  it('keeps loopback out of the proxy after the only relayed host server is shadowed', async () => {
    const host = { folder: '/tmp/host-list', servers: [calendar] }
    const tools = (await SessionMcpTools.for(relay, { bot, agent: 'claude' }, { host }))
      .withKeyEnv(keys)
      .beside(['calendar']).tools
    expect(tools.servers).toEqual([])
    expect(tools.env).toMatchObject(keys)
    expect(tools.relayed).toBe(true)
    const env = withSessionMcpToolsEnv({ HTTPS_PROXY: 'http://proxy.test:8080' }, tools)
    expect(env.NO_PROXY.split(',')).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost']))
  })

  it("puts them only in Codex's commands' env, where its token goes", async () => {
    const tools = (await SessionMcpTools.for(relay, { bot, agent: 'codex' }, {})).withKeyEnv(keys)
    expect(tools.env).toEqual({})
    expect(tools.commandEnv).toEqual({
      ...keys,
      ORCA_BOT_TOOLS_TOKEN: 'token'
    })
  })

  it('binds a daemon-kept launch to this app once it carries keys, whose gateway ends with the app', async () => {
    const daemon = {
      grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'token', front: 'daemon-front' })
    }
    const tools = await SessionMcpTools.for(daemon, { bot, agent: 'claude' }, {})
    expect(tools.appBound).toBe(false)
    expect(tools.withKeyEnv(keys).appBound).toBe(true)
    expect(tools.withKeyEnv(keys).beside(['calendar']).tools.appBound).toBe(true)
  })

  it('adds nothing to a launch that is not a bot, terminal agents included', async () => {
    const host = { folder: '/tmp/host-list', servers: [calendar] }
    for (const launch of [
      { bot: null, agent: 'claude' },
      { bot: null, agent: 'claude', terminal: true },
      { bot: null, agent: 'codex' }
    ]) {
      const tools = await SessionMcpTools.for(relay, launch, { host })
      const withKeys = tools.withKeyEnv(keys)
      expect(withKeys).toBe(tools)
      expect(JSON.stringify([withKeys.env, withKeys.commandEnv])).not.toContain(keys.WEATHER_KEY)
    }
    expect(SessionMcpTools.none.withKeyEnv(keys)).toBe(SessionMcpTools.none)
  })
})
