import { expect, it } from 'vitest'
import {
  CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY,
  createClaudeCliFlagSupport
} from '../../cli-capabilities/claude-cli-flag-support'
import { learnClaudeMcpServersDeliveryRefusal } from './claude-structured-launch-flags'

it('sends MCP servers on argv after a CLI could not read them from initialize', async () => {
  const claudeCliFlags = createClaudeCliFlagSupport({
    probe: async () => '2.1.330',
    keyOf: async () => '/usr/bin/claude\n1\n/repo',
    budgetMs: 500,
    now: () => 0
  })
  const cli = { command: '/usr/bin/claude', cwd: '/repo', env: {} }
  expect(await claudeCliFlags.check(CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY, cli)).toBe('supported')
  // The SDK ends the session over initialize's answer; the exit it causes doesn't say why.
  const refused = Promise.reject(
    new Error(
      'This Claude Code is too old to read MCP servers from the initialize request, so it started without them.'
    )
  )
  learnClaudeMcpServersDeliveryRefusal(
    claudeCliFlags,
    {
      pathToClaudeCodeExecutable: cli.command,
      cwd: cli.cwd,
      env: cli.env,
      options: { mcpServers: {}, mcpServersDelivery: 'initialize' }
    },
    { initializationResult: () => refused }
  )
  await refused.catch(() => {})

  expect(await claudeCliFlags.check(CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY, cli)).toBe(
    'unsupported'
  )
})
