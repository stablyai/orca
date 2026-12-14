import { expect, it, vi } from 'vitest'
import { createMcpAppHost, type McpAppHostOptions } from './mcp-app-host'

function fixture(callTool: McpAppHostOptions['callTool']) {
  const post = vi.fn()
  const host = createMcpAppHost({
    appVersion: 'test',
    csp: undefined,
    post,
    hostContext: vi.fn(),
    callTool,
    readResource: vi.fn(),
    openLink: vi.fn(),
    onSizeChanged: vi.fn(),
    onRequestTeardown: vi.fn()
  })
  return {
    post,
    call: (id: number | string) =>
      host.receive({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'chart' } }),
    cancel: (requestId: number) =>
      host.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })
  }
}

it('drops late results and errors only for requests cancelled while pending', async () => {
  const { call, cancel, post } = fixture(
    vi
      .fn()
      .mockResolvedValueOnce({ content: [] })
      .mockRejectedValueOnce(new Error('late'))
      .mockResolvedValue({ content: [] })
  )
  call(0)
  call(1)
  call('1')
  cancel(0)
  cancel(1)
  cancel(2)
  call(2)
  await Promise.resolve()
  expect(post.mock.calls).toEqual([
    [{ jsonrpc: '2.0', id: '1', result: { content: [] } }],
    [{ jsonrpc: '2.0', id: 2, result: { content: [] } }]
  ])
})

it('counts cancelled work against the in-flight limit until it settles', async () => {
  const { call, cancel, post } = fixture(async () => ({ content: [] }))
  for (let id = 0; id < 16; id++) {
    call(id)
    cancel(id)
  }
  call(16)
  expect(post).toHaveBeenCalledWith({
    jsonrpc: '2.0',
    id: 16,
    error: expect.objectContaining({ code: -32000 })
  })
  await Promise.resolve()
  call(17)
  await Promise.resolve()
  expect(post).toHaveBeenCalledTimes(2)
  expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 17, result: { content: [] } })
})
