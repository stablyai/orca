import { expect, it } from 'vitest'
import { mcpToolNameForServer, readAcpMcpAppMetadata } from './acp-mcp-app-metadata'

const completed = (rawOutput: unknown) => ({
  name: 'demo-mcp_widget',
  rawInput: { theme: 'dark' },
  rawOutput
})

it('reads the app OpenCode reports on a completed tool call', () => {
  const app = readAcpMcpAppMetadata(
    completed({
      metadata: {
        mcpApp: {
          server: 'demo-mcp',
          resourceUri: 'ui://demo/widget',
          content: [{ type: 'text', text: 'ready' }],
          structuredContent: { value: 3 },
          meta: { trace: 'abc' }
        }
      }
    })
  )

  expect(app).toEqual({
    server: 'demo-mcp',
    resourceUri: 'ui://demo/widget',
    tool: 'widget',
    input: { theme: 'dark' },
    result: {
      content: [{ type: 'text', text: 'ready' }],
      structuredContent: { value: 3 },
      _meta: { trace: 'abc' }
    }
  })
})

it('ignores a tool result with no app, no server or a non-ui resource', () => {
  expect(readAcpMcpAppMetadata(completed({ metadata: {} }))).toBeNull()
  expect(readAcpMcpAppMetadata(completed({ metadata: { mcpApp: { resourceUri: 'ui://x' } } }))).toBeNull()
  expect(
    readAcpMcpAppMetadata(
      completed({ metadata: { mcpApp: { server: 'demo', resourceUri: 'https://example.com' } } })
    )
  ).toBeNull()
  expect(readAcpMcpAppMetadata(completed('plain output'))).toBeNull()
})

it('strips OpenCode’s sanitized server prefix from the tool name', () => {
  expect(mcpToolNameForServer('demo-mcp_widget', 'demo-mcp')).toBe('widget')
  expect(mcpToolNameForServer('demo_mcp_widget', 'demo-mcp')).toBe('demo_mcp_widget')
  expect(mcpToolNameForServer('plain', 'demo-mcp')).toBe('plain')
})
