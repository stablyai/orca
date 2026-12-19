import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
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
import { changeBotToolCredentials, useBotToolCredentialsRoot } from './bot-tool-credentials'
import { writeBotToolServers } from './bot-tools-file'
import { botToolProblems } from './bot-tools-host'
import { botToolRelay } from './tool-relay/bot-tool-relay'
import type { BotToolsCli } from './bot-tools-home'

const state = vi.hoisted(() => {
  const launches: ClaudeStreamJsonLaunch[] = []
  return {
    key: Promise.resolve('/usr/bin/claude\n1\n/bot'),
    launches,
    statusAnswers: false,
    statusCalls: 0
  }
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
      mcpServerStatus: () =>
        ++state.statusCalls && state.statusAnswers
          ? Promise.resolve([])
          : Promise.reject(new Error('Query closed before response received')),
      close: async () => true
    }
  }
}))

const dirs: string[] = []
let cli: BotToolsCli

beforeEach(() => {
  state.launches = []
  state.statusAnswers = false
  state.statusCalls = 0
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
    {
      grant: async () => ({
        origin: 'http://127.0.0.1:1',
        token: 'fixture-token',
        identity: 'identity-key'
      })
    },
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

async function botTools(): Promise<SessionMcpTools> {
  return SessionMcpTools.for(
    {
      grant: async () => ({
        origin: 'http://127.0.0.1:1',
        token: 'relay-key-for-test',
        identity: 'identity-key-for-test'
      })
    },
    { bot: { botId: 'bot-1', folder: '/bot' }, agent: 'claude' },
    {
      own: [{ name: 'calendar', url: 'https://calendar.example/mcp', credential: 'calendar-cred' }]
    }
  )
}

const relayedHeaders = (launch: ClaudeStreamJsonLaunch | undefined): unknown => {
  const server = launch?.options.mcpServers?.calendar
  return server && 'headers' in server ? server.headers : undefined
}

it("waits for a bot's CLI version, so a current CLI gets the relay key only in initialize", async () => {
  state.key = Promise.resolve('/usr/bin/claude\n3\n/bot')
  await claudeBotToolProblems(cli, await botTools()).catch(() => undefined)

  expect(state.launches[0]?.options.mcpServersDelivery).toBe('initialize')
  expect(relayedHeaders(state.launches[0])).toEqual({ authorization: 'Bearer relay-key-for-test' })
  expect(state.launches[0]?.env?.ORCA_BOT_TOOLS_TOKEN).toBe('identity-key-for-test')
})

it("starts no CLI with a bot's relay key when its CLI version stays unknown and only relayed tools remain", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a binary lookup that finds nothing answers null.
  state.key = Promise.resolve(null) as unknown as Promise<string>
  const { notChecked } = await claudeBotToolProblems(cli, await botTools())

  expect(state.launches).toEqual([])
  expect(state.statusCalls).toBe(0)
  expect(notChecked.calendar?.detail).toMatch(/^Not checked/)
})

it("names a bot's relay key in env only for a CLI known to take servers on argv", async () => {
  state.key = Promise.resolve('/usr/bin/claude\n4\n/bot')
  await claudeBotToolProblems(cli, await botTools()).catch(() => undefined)
  await claudeBotToolProblems(cli, await botTools()).catch(() => undefined)

  expect(state.launches.map((launch) => launch.options.mcpServersDelivery)).toEqual([
    'initialize',
    'argv'
  ])
  expect(relayedHeaders(state.launches[1])).toEqual({
    authorization: 'Bearer ${ORCA_BOT_TOOLS_TOKEN}'
  })
  expect(state.launches[1]?.env?.ORCA_BOT_TOOLS_TOKEN).toBe('relay-key-for-test')
})

it("keeps a left-out tool's “Not checked” row when the check of the tools it sent fails", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a binary lookup that finds nothing answers null.
  state.key = Promise.resolve(null) as unknown as Promise<string>
  const tools = await SessionMcpTools.for(
    {
      grant: async () => ({
        origin: 'http://127.0.0.1:1',
        token: 'relay-key-for-test',
        identity: 'identity-key-for-test'
      })
    },
    { bot: { botId: 'bot-1', folder: '/bot' }, agent: 'claude' },
    {
      own: [
        { name: 'calendar', url: 'https://calendar.example/mcp', credential: 'calendar-cred' },
        { name: 'notes', command: 'notes-mcp', args: [], env: {} }
      ]
    }
  )
  // Only `notes` goes to Claude, whose status request then fails.
  const { checked, notChecked } = await claudeBotToolProblems(cli, tools)
  expect(state.statusCalls).toBe(1)
  expect(notChecked.calendar?.detail).toMatch(/^Not checked/)
  expect(checked.get('notes')).toMatchObject({ kind: 'failed' })
})

it("keeps a left-out tool's “Not checked” row over the relay's last refusal", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a binary lookup that finds nothing answers null.
  state.key = Promise.resolve(null) as unknown as Promise<string>
  state.statusAnswers = true
  const folder = await mkdtemp(join(tmpdir(), 'claude-check-rows-'))
  const grant = vi.spyOn(botToolRelay, 'grant').mockResolvedValue({
    origin: 'http://127.0.0.1:1',
    token: 'relay-key-for-test',
    identity: 'identity-key-for-test'
  })
  const lastProblem = vi
    .spyOn(botToolRelay, 'lastProblem')
    .mockReturnValue('The server refused its saved values.')
  useBotToolCredentialsRoot(join(folder, 'credentials'))
  try {
    changeBotToolCredentials(
      folder,
      new Map([['calendar-cred', { url: 'https://calendar.example/mcp', headers: {} }]])
    )
    await writeBotToolServers(folder, [
      { name: 'calendar', url: 'https://calendar.example/mcp', credential: 'calendar-cred' }
    ])
    const problems = await botToolProblems({ ...cli, folder })
    expect(problems.calendar?.detail).toMatch(/^Not checked/)
  } finally {
    useBotToolCredentialsRoot(null)
    grant.mockRestore()
    lastProblem.mockRestore()
    await rm(folder, { recursive: true, force: true })
  }
})

it('clears stale Claude needs-auth entries for checked bot servers before spawning', async () => {
  // A known CLI version, so the relayed server is sent.
  state.key = Promise.resolve('/usr/bin/claude\n5\n/bot')
  const configDir = cli.accountHome!
  const cacheFile = join(configDir, 'mcp-needs-auth-cache.json')
  writeFileSync(cacheFile, JSON.stringify({ atlassian: { timestamp: 1 }, keep: { timestamp: 2 } }))

  const tools = await SessionMcpTools.for(
    {
      grant: async () => ({
        origin: 'http://127.0.0.1:4100',
        token: 'bot-token',
        identity: 'bot-identity'
      })
    },
    { bot: { botId: 'bot-1', folder: '/bot' }, agent: 'claude' },
    {
      own: [{ name: 'atlassian', url: 'https://mcp.atlassian.com/v2/mcp', credential: 'cred1234' }]
    }
  )

  await expect(claudeBotToolProblems(cli, tools)).rejects.toThrow('could not check the tools')

  expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({ keep: { timestamp: 2 } })
})
