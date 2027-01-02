import { expect, it } from 'vitest'
import {
  piAppToolEntry,
  piDirectMcpServers,
  piMcpAppToolResult,
  piMcpToolName
} from './pi-mcp-apps'

it('names a Pi MCP tool as mcp__<server>__<tool>, sanitized', () => {
  expect(piMcpToolName('demo-mcp', 'widget')).toBe('mcp__demo_mcp__widget')
  expect(piMcpToolName('demo', 'a-b.c')).toBe('mcp__demo__a_b_c')
})

it('shortens a name past the provider limit with a stable hash', () => {
  const name = piMcpToolName('demo', 'x'.repeat(80))
  expect(name.length).toBeLessThanOrEqual(64)
  expect(name).toMatch(/_[0-9a-f]{8}$/)
  expect(piMcpToolName('demo', 'x'.repeat(80))).toBe(name)
})

it('reads a tool that renders an app from its ui resource, in both spellings', () => {
  const ui = piAppToolEntry('demo', {
    name: 'widget',
    _meta: { ui: { resourceUri: 'ui://demo/widget' } }
  })
  expect(ui).toMatchObject({ server: 'demo', tool: 'widget', resourceUri: 'ui://demo/widget' })

  const flat = piAppToolEntry('demo', {
    name: 'widget',
    _meta: { 'ui/resourceUri': 'ui://demo/widget' }
  })
  expect(flat?.resourceUri).toBe('ui://demo/widget')

  expect(piAppToolEntry('demo', { name: 'plain' })).toBeNull()
  expect(piAppToolEntry('demo', { name: 'plain', _meta: { ui: {} } })).toBeNull()
})

it('reads the server’s own result out of what Pi returned for the tool', () => {
  expect(
    piMcpAppToolResult({
      content: [{ type: 'text', text: 'converted' }],
      details: { server: 'demo', tool: 'widget' },
      structuredContent: {
        content: [{ type: 'text', text: 'raw' }],
        structuredContent: { value: 3 },
        isError: false
      }
    })
  ).toEqual({
    content: [{ type: 'text', text: 'raw' }],
    structuredContent: { value: 3 }
  })

  expect(
    piMcpAppToolResult({ content: [{ type: 'text', text: 'plain' }], details: {} })
  ).toEqual({ content: [{ type: 'text', text: 'plain' }] })
})

it('maps a session’s servers to direct clients, expanding a relayed header’s env', () => {
  expect(
    piDirectMcpServers(
      [
        { name: 'remote', url: 'https://example.com/mcp', headers: { 'x-key': 'v' } },
        {
          name: 'relayed',
          url: 'https://example.com/mcp',
          headers: { authorization: 'Bearer ${ORCA_MCP_TOKEN}' }
        },
        { name: 'local', command: 'node', args: ['server.js'], env: { A: '1' } }
      ],
      '/work',
      { ORCA_MCP_TOKEN: 'secret' }
    )
  ).toEqual([
    { name: 'remote', transport: 'http', url: 'https://example.com/mcp', headers: { 'x-key': 'v' } },
    {
      name: 'relayed',
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: { authorization: 'Bearer secret' }
    },
    {
      name: 'local',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { A: '1' },
      cwd: '/work'
    }
  ])
})
