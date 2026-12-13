// A bot chat's Claude launch, through the real launch builder: the relay key reaches Claude only in
// the servers it reads over stdin, or by its variable for a CLI known to need argv, never in env for
// a version Orca doesn't know.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { peekSessionHostMcpDelivered } from '../../../mcp-servers/session-host-mcp-delivery'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { createClaudeStructuredLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { createClaudeCliFlagSupport } from '../../cli-capabilities/claude-cli-flag-support'

let claudeDir: string
beforeEach(() => {
  claudeDir = mkdtempSync(join(tmpdir(), 'claude-bot-launch-'))
})
afterEach(() => {
  rmSync(claudeDir, { recursive: true, force: true })
})

async function launchBotChat(version: string | null, sessionId: string, refuseMcpConfig = false) {
  const record = agentSessionRecordFixture({
    sessionId,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: claudeDir }
  })
  const tools = await SessionMcpTools.for(
    {
      grant: async () => ({
        origin: 'http://127.0.0.1:1',
        token: 'relay-key-for-test',
        identity: 'identity-key-for-test'
      })
    },
    { bot: { botId: 'scout', folder: claudeDir }, agent: 'claude' },
    {
      own: [{ name: 'calendar', url: 'https://calendar.example/mcp', credential: 'cred-own' }],
      host: {
        folder: join(claudeDir, 'host'),
        servers: [{ name: 'tracker', url: 'https://tracker.example/mcp', credential: 'cred-host' }]
      }
    }
  )
  const cliFlags = createClaudeCliFlagSupport({
    probe: async () => version,
    keyOf: async () => `/usr/bin/claude\n${sessionId}\n${claudeDir}`,
    budgetMs: 500,
    now: () => 0
  })
  if (refuseMcpConfig) {
    cliFlags.observeExit(
      { command: '/usr/bin/claude', cwd: claudeDir, env: { CLAUDE_CONFIG_DIR: claudeDir } },
      new Error(
        "--mcp-config is disabled by your organization's managed settings (disableSideloadFlags)"
      )
    )
    // The refusal is recorded once the binary's key resolves.
    await Promise.resolve()
  }
  const resolve = createClaudeStructuredLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: async () => record },
    resolveWorkspacePath: async () => claudeDir,
    resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin' }),
    resolveEnv: () => ({ CLAUDE_CONFIG_DIR: claudeDir }),
    resolveToolServers: async () => tools,
    resolveLaunchArgs: () => [],
    resolveCommand: async () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    cliFlags
  })
  const resolved = await resolve({
    identity: {
      sessionId,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    },
    spawnToken: null
  })
  const authorization = (name: string): unknown => {
    const server = resolved.options.mcpServers?.[name]
    return server && 'headers' in server ? server.headers?.authorization : undefined
  }
  return { resolved, authorization }
}

describe('a bot chat’s Claude launch', () => {
  it('sends the relay key only over initialize to a current CLI', async () => {
    const { resolved, authorization } = await launchBotChat('2.1.337', 'claude-bot-current')
    expect(resolved.options.mcpServersDelivery).toBe('initialize')
    expect(authorization('calendar')).toBe('Bearer relay-key-for-test')
    expect(resolved.env.ORCA_BOT_TOOLS_TOKEN).toBe('identity-key-for-test')
    expect(JSON.stringify(resolved.env)).not.toContain('relay-key-for-test')
  })

  it('names the relay key by its variable for a CLI known to need argv', async () => {
    const { resolved, authorization } = await launchBotChat('2.1.325', 'claude-bot-old')
    expect(resolved.options.mcpServersDelivery).toBe('argv')
    expect(authorization('calendar')).toBe('Bearer ${ORCA_BOT_TOOLS_TOKEN}')
    expect(resolved.env.ORCA_BOT_TOOLS_TOKEN).toBe('relay-key-for-test')
  })

  it('keeps the relay key out of env when managed settings refuse the servers', async () => {
    const { resolved } = await launchBotChat('2.1.325', 'claude-bot-refused', true)
    expect(resolved.options.mcpServers).toBeUndefined()
    expect(JSON.stringify(resolved.env)).not.toContain('relay-key-for-test')
    expect(resolved.env.ORCA_BOT_TOOLS_TOKEN).toBe('identity-key-for-test')
  })

  it('leaves the relayed tools out for an unknown CLI, and records none of them as delivered', async () => {
    const { resolved } = await launchBotChat(null, 'claude-bot-unknown')
    expect(resolved.options.mcpServers?.calendar).toBeUndefined()
    expect(resolved.options.mcpServers?.tracker).toBeUndefined()
    expect(JSON.stringify(resolved.env)).not.toContain('relay-key-for-test')
    expect(resolved.env.ORCA_BOT_TOOLS_TOKEN).toBe('identity-key-for-test')
    expect([...(peekSessionHostMcpDelivered('claude-bot-unknown') ?? [])]).toEqual([])
  })
})
