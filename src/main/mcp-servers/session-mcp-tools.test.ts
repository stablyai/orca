import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BotToolServer } from '#shared/bot-tools'
import { deliverHostMcpServersBesideConfig } from './session-host-mcp-delivery'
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

  it('lets an enabled Orca server through a disabled Antigravity entry of the same name', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-antigravity-mcp-'))
    try {
      const chatHome = join(root, 'antigravity-agy-chat')
      const config = join(chatHome, 'config', 'mcp_config.json')
      mkdirSync(join(chatHome, 'config'), { recursive: true })
      writeFileSync(
        config,
        JSON.stringify({
          mcpServers: {
            calendar: { type: 'http', url: 'https://calendar.example/mcp', disabled: true }
          }
        })
      )
      const host = { folder: '/tmp/host-list', servers: [calendar] }
      const launch = (sessionId: string) => ({
        record: { sessionId },
        toolServers: () => SessionMcpTools.for(relay, { bot: null, agent: 'antigravity' }, { host })
      })
      const launchInput = {
        env: { GEMINI_HOME: chatHome },
        cwd: root,
        directBridged: true
      }

      const disabled = await deliverHostMcpServersBesideConfig(
        launch('antigravity-disabled'),
        'antigravity',
        launchInput
      )
      expect(disabled.servers.map((server) => server.name)).toEqual(['calendar'])

      writeFileSync(
        config,
        JSON.stringify({
          mcpServers: { calendar: { type: 'http', url: 'https://calendar.example/mcp' } }
        })
      )
      const enabled = await deliverHostMcpServersBesideConfig(
        launch('antigravity-enabled'),
        'antigravity',
        launchInput
      )
      expect(enabled.servers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
