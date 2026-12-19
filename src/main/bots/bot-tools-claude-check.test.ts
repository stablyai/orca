import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY,
  claudeCliFlagSupport
} from '../claude/cli-capabilities/claude-cli-flag-support'
import type * as ClaudeCliFlagSupportModule from '../claude/cli-capabilities/claude-cli-flag-support'
import type { ClaudeStreamJsonLaunch } from '../claude/claude-stream-json-connection'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { claudeBotToolProblems } from './bot-tools-claude-check'
import type { BotToolsCli } from './bot-tools-home'

const state = vi.hoisted(() => {
  const launches: ClaudeStreamJsonLaunch[] = []
  return { key: Promise.resolve('/usr/bin/claude\n1\n/bot'), launches }
})

vi.mock('../claude/cli-capabilities/claude-cli-flag-support', async (importOriginal) => {
  const actual = await importOriginal<typeof ClaudeCliFlagSupportModule>()
  return {
    ...actual,
    claudeCliFlagSupport: actual.createClaudeCliFlagSupport({
      probe: async () => '2.1.330',
      keyOf: () => state.key,
      budgetMs: 500,
      now: () => 0
    })
  }
})

// A CLI that reports a version new enough but answers initialize like an older one.
vi.mock('../claude/claude-stream-json-connection', () => ({
  openClaudeStreamJsonConnection: async (launch: ClaudeStreamJsonLaunch) => {
    state.launches.push(launch)
    const tooOld = new Error(
      'This Claude Code is too old to read MCP servers from the initialize request, so it started without them.'
    )
    return {
      initializationResult: () => Promise.reject(tooOld),
      mcpServerStatus: () => Promise.reject(new Error('Query closed before response received')),
      close: async () => true
    }
  }
}))

const dirs: string[] = []
let cli: BotToolsCli

beforeEach(() => {
  state.launches = []
  const configDir = mkdtempSync(join(tmpdir(), 'claude-check-needs-auth-'))
  dirs.push(configDir)
  cli = {
    agent: 'claude',
    botId: 'bot-1',
    folder: '/bot',
    signInFolder: '/bot-sign-in',
    otherBotFolders: [],
    command: '/usr/bin/claude',
    prefixArgs: [],
    env: { CLAUDE_CONFIG_DIR: configDir },
    accountHome: configDir
  }
})

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function docsTools(): Promise<SessionMcpTools> {
  return SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'fixture-token' }) },
    { bot: null, agent: 'claude' },
    {
      host: {
        folder: '/host',
        servers: [{ name: 'docs', command: 'docs-mcp', args: [], env: { DOCS_TOKEN: 'fixture' } }]
      }
    }
  )
}

it('sends the next check its servers on argv after a CLI could not read them from initialize', async () => {
  const tools = await docsTools()
  const launch = { command: cli.command, prefixArgs: cli.prefixArgs, cwd: cli.folder, env: cli.env }
  expect(await claudeCliFlagSupport.check(CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY, launch)).toBe(
    'supported'
  )

  await expect(claudeBotToolProblems(cli, tools)).rejects.toThrow('could not check the tools')
  await expect(claudeBotToolProblems(cli, tools)).rejects.toThrow('could not check the tools')

  expect(state.launches.map((launch) => launch.options.mcpServersDelivery)).toEqual([
    'initialize',
    'argv'
  ])
})

it('starts no CLI for a check let go of while its delivery was chosen', async () => {
  const tools = await docsTools()
  const key = Promise.withResolvers<string>()
  state.key = key.promise
  const abort = new AbortController()

  const check = claudeBotToolProblems(cli, tools, abort.signal)
  abort.abort()
  key.resolve('/usr/bin/claude\n2\n/bot')

  await expect(check).rejects.toThrow()
  expect(state.launches).toEqual([])
})

it('clears stale Claude needs-auth entries for checked bot servers before spawning', async () => {
  const configDir = cli.accountHome!
  const cacheFile = join(configDir, 'mcp-needs-auth-cache.json')
  writeFileSync(cacheFile, JSON.stringify({ atlassian: { timestamp: 1 }, keep: { timestamp: 2 } }))

  const tools = await SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:4100', token: 'bot-token' }) },
    { bot: { botId: 'bot-1', folder: '/bot' }, agent: 'claude' },
    {
      own: [{ name: 'atlassian', url: 'https://mcp.atlassian.com/v2/mcp', credential: 'cred1234' }]
    }
  )

  await expect(claudeBotToolProblems(cli, tools)).rejects.toThrow('could not check the tools')

  expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({ keep: { timestamp: 2 } })
})
