import { expect, it } from 'vitest'
import type { McpAppToolResult } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { createMcpAppHost } from './mcp-app-host'

it('retires cancelled replies without cancelling another request with a different JSON-RPC ID', async () => {
  const success = Promise.withResolvers<McpAppToolResult>()
  const failure = Promise.withResolvers<McpAppToolResult>()
  const live = Promise.withResolvers<McpAppToolResult>()
  const replies: unknown[] = []
  const host = createMcpAppHost({
    appVersion: 'fixture',
    csp: undefined,
    post: (message) => replies.push(message),
    hostContext: () => ({
      theme: 'dark',
      styles: { variables: {} },
      displayMode: 'inline',
      availableDisplayModes: ['inline'],
      containerDimensions: { width: 640, maxHeight: 2000 },
      platform: 'desktop',
      locale: 'en',
      timeZone: 'UTC',
      userAgent: 'fixture',
      deviceCapabilities: { touch: false, hover: true }
    }),
    callTool: (name) =>
      name === 'success' ? success.promise : name === 'failure' ? failure.promise : live.promise,
    readResource: async () => ({ contents: [] }),
    openLink: async () => {},
    onSizeChanged: () => {},
    onRequestTeardown: () => {}
  })
  host.receive({ jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'success' } })
  host.receive({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'failure' } })
  host.receive({ jsonrpc: '2.0', id: '0', method: 'tools/call', params: { name: 'live' } })
  host.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 0 } })
  host.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })
  success.resolve({ content: [{ type: 'text', text: 'late success' }] })
  failure.reject(new Error('late failure'))
  live.resolve({ content: [{ type: 'text', text: 'live result' }] })
  await Promise.allSettled([success.promise, failure.promise, live.promise])
  expect(replies).toEqual([
    { jsonrpc: '2.0', id: '0', result: { content: [{ type: 'text', text: 'live result' }] } }
  ])
  host.dispose()
})
