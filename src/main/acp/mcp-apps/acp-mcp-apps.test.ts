import { expect, it } from 'vitest'
import {
  acpServerToolDefinition,
  createAcpMcpApps,
  toDirectServer,
  type AcpMcpAppHost
} from './acp-mcp-apps'

function host(overrides: Partial<AcpMcpAppHost> = {}): AcpMcpAppHost {
  return {
    ended: false,
    connection: { closed: false },
    mcpServers: [],
    cwd: '/work',
    ...overrides
  }
}

const httpServer = {
  type: 'http' as const,
  name: 'remote',
  url: 'https://example.com/mcp',
  headers: [{ name: 'k', value: 'v' }]
}

const stdioServer = {
  name: 'local',
  command: 'node',
  args: ['server.js'],
  env: [{ name: 'A', value: '1' }]
}

it('maps an ACP server to a direct client, skipping an agent-hosted one', () => {
  expect(toDirectServer(httpServer, '/work')).toEqual({
    name: 'remote',
    transport: 'http',
    url: 'https://example.com/mcp',
    headers: { k: 'v' }
  })

  expect(toDirectServer(stdioServer, '/work')).toEqual({
    name: 'local',
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    env: { A: '1' },
    cwd: '/work'
  })

  expect(toDirectServer({ type: 'acp', name: 'hosted', serverId: 'x' }, '/work')).toBeNull()
})

it('resolves the server tool behind OpenCode’s sanitized <server>_<tool> name', () => {
  const definitions = [{ name: 'a-b.c' }, { name: 'plain' }, {}]
  expect(acpServerToolDefinition(definitions, 'a-b_c')).toEqual({ name: 'a-b.c' })
  expect(acpServerToolDefinition(definitions, 'plain')).toEqual({ name: 'plain' })
  expect(acpServerToolDefinition(definitions, 'missing')).toBeUndefined()
})

it('refuses an app call when the server is unknown', async () => {
  const apps = createAcpMcpApps(new Map([['s1', host()]]))
  const call = apps.callTool('s1', { server: 'missing', tool: 't', arguments: {} })
  await expect(call).rejects.toThrow('MCP server not available: missing')
})

it('refuses an app call when the chat’s agent is gone', async () => {
  const apps = createAcpMcpApps(new Map([['s1', host({ ended: true })]]))
  const read = apps.readResource('s1', { server: 'demo', uri: 'ui://demo/widget' })
  await expect(read).rejects.toThrow('The agent is not running in this chat')
})
