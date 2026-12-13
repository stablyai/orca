import { expect, it } from 'vitest'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { createClaudeCliFlagSupport } from '../../cli-capabilities/claude-cli-flag-support'
import { claudeBotSessionOptions } from './claude-bot-session-options'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'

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
