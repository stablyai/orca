import { expect, it } from 'vitest'
import { SessionMcpTools, withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import { createClaudeCliFlagSupport } from '../../cli-capabilities/claude-cli-flag-support'
import { claudeBotSessionOptions } from './claude-bot-session-options'
import { claudeLaunchServersFor, resolveClaudeLaunchFlags } from './claude-structured-launch-flags'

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

// A bot chat's launch steps: its flags, then its servers for the delivery the CLI's version allows.
it.each([
  ['2.1.337', 'initialize', 'Bearer relay-key-for-test', 'identity-key-for-test'],
  ['2.1.325', 'argv', 'Bearer ${ORCA_BOT_TOOLS_TOKEN}', 'relay-key-for-test'],
  [null, 'argv', undefined, 'identity-key-for-test']
] as const)(
  'gives a bot chat on Claude %s its servers over %s, the relay key only where it must be',
  async (version, delivery, authorization, envKey) => {
    const cliFlags = createClaudeCliFlagSupport({
      probe: async () => version,
      keyOf: async () => '/usr/bin/claude\n2\n/bot',
      budgetMs: 500,
      now: () => 0
    })
    const cli = { command: '/usr/bin/claude', cwd: '/bot', env: {} }
    const flags = await resolveClaudeLaunchFlags({ cliFlags }, 'session-2', cli)
    const tools = await SessionMcpTools.for(
      {
        grant: async () => ({
          origin: 'http://127.0.0.1:1',
          token: 'relay-key-for-test',
          identity: 'identity-key-for-test'
        })
      },
      { bot: { botId: 'bot-1', folder: '/bot' }, agent: 'claude' },
      { own: [{ name: 'calendar', url: 'https://calendar.example/mcp', credential: 'cred-1' }] }
    )
    const chosen = await claudeLaunchServersFor(
      tools,
      flags.mcpServersDelivery,
      (flag, ...budget) => cliFlags.check(flag, cli, ...budget)
    )
    const options = await claudeBotSessionOptions(
      { instructions: async () => null },
      [],
      chosen.tools,
      {
        ...flags,
        mcpServersDelivery: chosen.mcpServersDelivery
      }
    )
    const calendar = options.mcpServers?.calendar
    expect(calendar && 'headers' in calendar ? calendar.headers?.authorization : undefined).toBe(
      authorization
    )
    expect(options.mcpServersDelivery ?? 'argv').toBe(delivery)
    expect(withSessionMcpToolsEnv({}, chosen.tools).ORCA_BOT_TOOLS_TOKEN).toBe(envKey)
  }
)
