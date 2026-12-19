import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import {
  ALL_MCP_SERVER_WORKSPACES,
  type McpServer
} from '../../../../../shared/mcp-servers/mcp-servers'
import { mcpAgentsSummary } from './mcp-server-words'

const SERVER: McpServer = {
  id: 'plugin-server-1',
  name: 'linear',
  detail: 'https://mcp.linear.app/mcp',
  transport: 'http',
  remote: false,
  agentsOff: [],
  workspaces: ALL_MCP_SERVER_WORKSPACES,
  sharedProcess: false,
  plugin: { key: 'example-plugin', name: 'Example Plugin' }
}

const NONE = { grok: false, cursor: false, droid: false, antigravity: false } as const

describe('mcpAgentsSummary', () => {
  it('excludes unconsented file-based agents from the summary count until allowed', () => {
    const installed = ['claude', 'codex', 'antigravity']
    const allowed = { ...NONE, antigravity: true }
    const codexOff = { ...SERVER, agentsOff: ['codex'] }

    expect(mcpAgentsSummary(SERVER, installed, translate, NONE)).toBe('2 of 3 agents')
    expect(mcpAgentsSummary(SERVER, ['antigravity'], translate, NONE)).toBe('No agents')
    expect(mcpAgentsSummary(codexOff, installed, translate, NONE)).toBe('1 of 3 agents')
    expect(mcpAgentsSummary(SERVER, installed, translate, allowed)).toBe('All agents')
    expect(mcpAgentsSummary(SERVER, ['claude', 'codex'], translate, NONE)).toBe('All agents')
  })
})
