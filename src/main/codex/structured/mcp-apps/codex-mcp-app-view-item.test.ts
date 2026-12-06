import { describe, expect, it } from 'vitest'
import { ClaudeMcpAppToolCatalog } from '../../../claude/structured/mcp-apps/claude-mcp-app-tool-catalog'
import { codexMcpAppMarker, codexMcpAppToolResult } from './codex-mcp-app-view-item'

describe('what an agent reports about an MCP tool with a view', () => {
  it("reads a Codex item's view from either field, and its result or its failure", () => {
    const item = { type: 'mcpToolCall', id: 'exec-1', server: 'fixture', tool: 'show_counter' }
    const marker = {
      server: 'fixture',
      tool: 'show_counter',
      resourceUri: 'ui://fixture/counter.html'
    }
    expect(codexMcpAppMarker({ ...item, mcpAppResourceUri: marker.resourceUri })).toEqual(marker)
    expect(
      codexMcpAppMarker({
        ...item,
        mcpAppResourceUri: 'ui://fixture/older.html',
        mcpAppUi: { resourceUri: marker.resourceUri, preferredModelDisplayMode: 'inline' }
      })
    ).toEqual(marker)
    expect(codexMcpAppMarker({ ...item, mcpAppUi: null })).toBeNull()
    expect(codexMcpAppMarker({ ...item, mcpAppResourceUri: 'https://example.com/x' })).toBeNull()
    expect(
      codexMcpAppMarker({ ...item, server: undefined, mcpAppResourceUri: marker.resourceUri })
    ).toBeNull()

    expect(
      codexMcpAppToolResult({
        ...item,
        result: {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { count: 3 },
          _meta: null
        }
      })
    ).toEqual({ content: [{ type: 'text', text: 'ok' }], structuredContent: { count: 3 } })
    expect(codexMcpAppToolResult({ ...item, result: null, error: { message: 'refused' } })).toEqual(
      {
        content: [{ type: 'text', text: 'refused' }],
        isError: true
      }
    )
    expect(codexMcpAppToolResult({ ...item, result: null, error: null })).toBeNull()
  })

  it('finds a Claude tool by the name Claude Code gives it, and knows what it has not listed yet', async () => {
    const catalog = new ClaudeMcpAppToolCatalog(async () => [
      {
        name: 'my server',
        status: 'connected',
        tools: [
          { name: 'show_counter', _meta: { ui: { resourceUri: 'ui://fixture/counter.html' } } },
          { name: 'save', _meta: { ui: { visibility: ['app'] } } },
          { name: 'plain_echo' }
        ]
      },
      { name: 'pending', status: 'pending' }
    ])
    expect(catalog.find('mcp__my_server__show_counter')).toBeUndefined()
    await catalog.refresh()
    expect(catalog.find('mcp__my_server__show_counter')).toMatchObject({
      server: 'my server',
      name: 'show_counter',
      ui: { resourceUri: 'ui://fixture/counter.html', visibility: ['model', 'app'] }
    })
    expect(catalog.find('mcp__my_server__save')?.ui).toEqual({
      resourceUri: null,
      visibility: ['app']
    })
    expect(catalog.find('mcp__my_server__plain_echo')?.ui.resourceUri).toBeNull()
    // A tool of a listed server that is not listed has no view; a tool of an unlisted server may.
    expect(catalog.find('mcp__my_server__missing')).toBeNull()
    expect(catalog.find('mcp__pending__show')).toBeUndefined()
    expect(catalog.toolsOf('my server').map((tool) => tool.name)).toEqual([
      'show_counter',
      'save',
      'plain_echo'
    ])
  })
})
