import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import {
  CLAUDE_MCP_CONFIG_FLAG,
  createClaudeCliFlagSupport
} from '../../cli-capabilities/claude-cli-flag-support'
import { forgetClaudeNeedsAuth } from '../../configuration/claude-needs-auth-cache'
import { claudeBotSessionOptions } from './claude-bot-session-options'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'
import { claudeStructuredLaunchPart } from './claude-structured-launch-resolution'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

async function launchOptions(version: string | null) {
  const cliFlags = createClaudeCliFlagSupport({
    probe: async () => version,
    keyOf: async () => '/usr/bin/claude\n1\n/repo',
    budgetMs: 500,
    now: () => 0
  })
  const flags = await resolveClaudeLaunchFlags({ cliFlags }, 'session-1', {
    command: '/usr/bin/claude',
    cwd: '/repo',
    env: {}
  })
  const tools = await SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'fixture-token' }) },
    { bot: null, agent: 'claude' },
    {
      host: {
        folder: '/host',
        servers: [{ name: 'docs', command: 'docs-mcp', args: [], env: { DOCS_TOKEN: 'fixture' } }]
      }
    }
  )
  return claudeBotSessionOptions({ instructions: async () => null }, [], tools, flags)
}

// On argv the servers' env and headers sit on Claude's command line for any local user to read.
it.each([
  ['2.1.337', 'initialize'],
  ['2.1.326', 'initialize'],
  ['2.1.325', 'argv'],
  [null, 'argv']
] as const)('sends MCP servers to Claude %s over %s', async (version, delivery) => {
  const options = await launchOptions(version)
  expect(options.mcpServers).toHaveProperty('docs')
  expect(options.mcpServersDelivery).toBe(delivery)
})

it('keeps look-around runs ephemeral in Claude without stripping tools and still resumes legacy transcripts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-look-around-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const repo = join(root, 'repo')
  const savedSessionId = '11111111-1111-4111-8111-111111111111'
  const handle = claudeProviderHandle(savedSessionId, 'leaf-1')
  const resolve = async (readOnly: 'look-around' | null, hasSavedTranscript: boolean) => {
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'claude',
      providerHandleChain: [
        { linkId: 'link-1', handle, origin: 'created' as const, mintedAtFence: 1, observedAt: 1 }
      ],
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
    }
    return claudeStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system', env: {} }),
      hasTranscript: async () => hasSavedTranscript
    })(
      {
        record,
        launchDirectory: async () => repo,
        baseEnvironment: async () => ({}),
        launchEnv: () => ({}),
        environment: async () => ({}),
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly,
        toolFree: false
      },
      {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'claude',
        providerHandle: handle
      }
    )
  }

  const ephemeralLook = await resolve('look-around', false)
  expect(ephemeralLook.launch.options.persistSession).toBe(false)
  expect(ephemeralLook.launch.options.tools).toBeUndefined()
  expect(ephemeralLook.launch.options.strictMcpConfig).toBeUndefined()
  expect(ephemeralLook.launch.resumesTranscript).toBe(false)
  expect(ephemeralLook.launch.options.resume).toBeUndefined()
  expect(ephemeralLook.launch.options.sessionId).toBe(savedSessionId)

  const legacyLook = await resolve('look-around', true)
  expect(legacyLook.launch.options.persistSession).toBe(false)
  expect(legacyLook.launch.resumesTranscript).toBe(true)
  expect(legacyLook.launch.options.resume).toBe(savedSessionId)

  const normal = await resolve(null, false)
  expect(normal.launch.options.persistSession).toBeUndefined()
  expect(normal.launch.resumesTranscript).toBe(true)
  expect(normal.launch.options.resume).toBe(savedSessionId)
})

it('clears stale Claude needs-auth cache entries for bot-own MCP servers unless --mcp-config is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-bot-needs-auth-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const botFolder = join(root, 'bot')
  mkdirSync(accountHome, { recursive: true })
  mkdirSync(botFolder, { recursive: true })
  const cacheFile = join(accountHome, 'mcp-needs-auth-cache.json')
  writeFileSync(cacheFile, JSON.stringify({ atlassian: { timestamp: 1 }, keep: { timestamp: 2 } }))

  const record = {
    ...agentSessionRecordFixture(),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
  }
  const tools = await SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:4100', token: 'bot-token' }) },
    { bot: { botId: 'bot-1', folder: botFolder }, agent: 'claude' },
    {
      own: [{ name: 'atlassian', url: 'https://mcp.atlassian.com/v2/mcp', credential: 'cred1234' }]
    }
  )
  const runLaunch = (cliFlags?: ReturnType<typeof createClaudeCliFlagSupport>) =>
    claudeStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      resolveCommand: () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system', env: {} }),
      hasTranscript: async () => false,
      ...(cliFlags ? { cliFlags } : {})
    })(
      {
        record,
        launchDirectory: async () => botFolder,
        baseEnvironment: async () => ({}),
        launchEnv: () => ({}),
        environment: async () => ({}),
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => tools,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly: null,
        toolFree: false
      },
      {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent: 'claude',
        providerHandle: null
      }
    )

  // Managed settings refusing --mcp-config deliver no servers, so the cache stays untouched.
  const refusingFlags = createClaudeCliFlagSupport({
    probe: async () => '2.1.337',
    keyOf: async () => `/usr/bin/claude\n1\n${botFolder}`,
    budgetMs: 500,
    now: () => 0
  })
  refusingFlags.observeExit(
    { command: '/usr/bin/claude', cwd: botFolder, env: { CLAUDE_CONFIG_DIR: accountHome } },
    new Error(
      `${CLAUDE_MCP_CONFIG_FLAG.option} is disabled by your organization's managed settings (disableSideloadFlags)`
    )
  )
  const refusedLaunch = await runLaunch(refusingFlags)
  expect(refusedLaunch.launch.options.mcpServers).toBeUndefined()
  await forgetClaudeNeedsAuth(accountHome, ['unrelated'])
  expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({
    atlassian: { timestamp: 1 },
    keep: { timestamp: 2 }
  })

  // Normal launch delivers the bot's own server and prunes its stale needs-auth entry.
  const deliveredLaunch = await runLaunch()
  expect(deliveredLaunch.launch.options.mcpServers).toHaveProperty('atlassian')
  await forgetClaudeNeedsAuth(accountHome, ['unrelated'])
  expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({ keep: { timestamp: 2 } })
})

function autoCompactOptions(basis: {
  readOnly?: ReadOnlySessionMode
  autoCompactPercent?: number
}) {
  return claudeBotSessionOptions(
    { instructions: async () => null, ...basis },
    [],
    SessionMcpTools.none,
    { refused: { envToDelete: [], mcpConfig: false }, mcpServersDelivery: 'argv' }
  )
}

describe('claudeBotSessionOptions auto compact', () => {
  it('passes the threshold in flag settings, where settings files cannot override it', async () => {
    expect((await autoCompactOptions({ autoCompactPercent: 40 })).settings).toEqual({
      env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '40' }
    })
  })

  it('keeps a reply-only run’s hooks off when it adds the threshold', async () => {
    expect(
      (await autoCompactOptions({ readOnly: 'reply-only', autoCompactPercent: 55 })).settings
    ).toEqual({
      disableAllHooks: true,
      env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '55' }
    })
  })

  it('adds no settings when the bot keeps Claude Code’s own threshold', async () => {
    expect((await autoCompactOptions({})).settings).toBeUndefined()
  })
})
