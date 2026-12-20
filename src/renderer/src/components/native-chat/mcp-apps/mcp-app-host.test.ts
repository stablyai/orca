import { expect, it, vi } from 'vitest'
import type { McpAppToolResult } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { createMcpAppHost, type McpAppHostOptions } from './mcp-app-host'

function fixture(
  callTool: McpAppHostOptions['callTool'],
  readResource: McpAppHostOptions['readResource'] = vi.fn(),
  extras?: McpAppHostOptions['extras']
) {
  const replies: unknown[] = []
  const host = createMcpAppHost({
    appVersion: 'test',
    csp: undefined,
    post: (message) => replies.push(message),
    hostContext: vi.fn(),
    callTool,
    readResource,
    extras,
    openLink: vi.fn(),
    onSizeChanged: vi.fn(),
    onRequestTeardown: vi.fn()
  })
  return {
    host,
    replies,
    call: (id: number | string, name = 'tool') =>
      host.receive({ jsonrpc: '2.0', id, method: 'tools/call', params: { name } }),
    cancel: (requestId: number | string) =>
      host.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })
  }
}

it('defers preview reads until success and drops cancelled readers before dispatch', async () => {
  const reads: string[] = []
  const { host, cancel } = fixture(vi.fn(), async (uri) => reads.push(uri))
  host.setToolCall({ input: {}, result: null })
  for (const id of [1, 2]) {
    host.receive({
      jsonrpc: '2.0',
      id,
      method: 'resources/read',
      params: { uri: `ui://app/${id}` }
    })
  }
  expect(reads).toEqual([])
  cancel(1)
  host.setToolCall({ input: {}, result: { content: [] } })
  await vi.waitFor(() => expect(reads).toEqual(['ui://app/2']))
  host.dispose()
})

it('keeps failed and cancelled previews closed to early and late resource requests', async () => {
  for (const end of [
    { result: { content: [], isError: true } },
    { result: null, cancelled: 'stopped' }
  ]) {
    const reads: string[] = []
    const { host, replies } = fixture(vi.fn(), async (uri) => reads.push(uri))
    const read = (id: number) =>
      host.receive({
        jsonrpc: '2.0',
        id,
        method: 'resources/read',
        params: { uri: 'ui://app/data' }
      })
    host.setToolCall({ input: null, result: null })
    read(1)
    host.setToolCall({ input: null, ...end })
    read(2)
    await vi.waitFor(() => expect(replies).toHaveLength(2))
    expect(replies).toEqual([
      expect.objectContaining({ error: expect.anything() }),
      expect.objectContaining({ error: expect.anything() })
    ])
    expect(reads).toEqual([])
    host.dispose()
  }
})

it('releases linked downloads only after successful settlement and while still requested', async () => {
  const reads: string[] = []
  const { host, cancel } = fixture(vi.fn(), async (uri) => reads.push(uri), {
    downloadFile: async ([file], read) => {
      if (file?.kind === 'link') {
        await read(file.uri)
      }
    }
  })
  host.setToolCall({ input: null, result: null })
  for (const id of [1, 2]) {
    host.receive({
      jsonrpc: '2.0',
      id,
      method: 'ui/download-file',
      params: { contents: [{ type: 'resource_link', uri: `ui://app/${id}` }] }
    })
  }
  expect(reads).toEqual([])
  cancel(1)
  host.setToolCall({ input: {}, result: { content: [] } })
  await vi.waitFor(() => expect(reads).toEqual(['ui://app/2']))
  host.dispose()
})

it('suppresses late results and errors for cancelled ids, aborts their signal, and keeps other ids live', async () => {
  const signals = new Map<string, AbortSignal | undefined>()
  const cancelledResult = Promise.withResolvers<McpAppToolResult>()
  const cancelledError = Promise.withResolvers<McpAppToolResult>()
  const reusedId = Promise.withResolvers<McpAppToolResult>()
  const stringId = Promise.withResolvers<McpAppToolResult>()
  const afterCancel = Promise.withResolvers<McpAppToolResult>()
  const pending = new Map<string, Promise<McpAppToolResult>>([
    ['cancelledResult', cancelledResult.promise],
    ['cancelledError', cancelledError.promise],
    ['reusedId', reusedId.promise],
    ['stringId', stringId.promise],
    ['afterCancel', afterCancel.promise]
  ])
  const { host, call, cancel, replies } = fixture((name, _args, signal) => {
    signals.set(name, signal)
    return pending.get(name) ?? Promise.resolve({ content: [] })
  })

  call(0, 'cancelledResult')
  call(1, 'cancelledError')
  call('1', 'stringId')
  cancel(0)
  cancel(1)
  cancel(2)
  call(0, 'reusedId')
  call(2, 'afterCancel')

  expect(signals.get('cancelledResult')?.aborted).toBe(true)
  expect(signals.get('cancelledError')?.aborted).toBe(true)
  expect(signals.get('reusedId')?.aborted).toBe(false)
  expect(signals.get('stringId')?.aborted).toBe(false)
  expect(signals.get('afterCancel')?.aborted).toBe(false)

  cancelledResult.resolve({ content: [{ type: 'text', text: 'stale' }] })
  cancelledError.reject(new Error('late error'))
  reusedId.resolve({ content: [{ type: 'text', text: 'reused' }] })
  stringId.resolve({ content: [{ type: 'text', text: 'string-id' }] })
  afterCancel.resolve({ content: [{ type: 'text', text: 'after-cancel' }] })
  await Promise.allSettled(pending.values())

  expect(replies).toEqual([
    { jsonrpc: '2.0', id: 0, result: { content: [{ type: 'text', text: 'reused' }] } },
    { jsonrpc: '2.0', id: '1', result: { content: [{ type: 'text', text: 'string-id' }] } },
    { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'after-cancel' }] } }
  ])
  host.dispose()
})

it('keeps cancelled requests counted against the in-flight limit until they settle', async () => {
  const blockers = Array.from({ length: 16 }, () => Promise.withResolvers<McpAppToolResult>())
  const followUp = Promise.withResolvers<McpAppToolResult>()
  let calls = 0
  const { host, call, cancel, replies } = fixture(() => {
    const blocker = blockers[calls++]
    return blocker ? blocker.promise : followUp.promise
  })

  for (let id = 0; id < 16; id++) {
    call(id)
    cancel(id)
  }
  call(16)
  expect(replies).toEqual([
    { jsonrpc: '2.0', id: 16, error: expect.objectContaining({ code: -32000 }) }
  ])

  for (const blocker of blockers) {
    blocker.resolve({ content: [] })
  }
  await Promise.all(blockers.map((blocker) => blocker.promise))

  call(17)
  followUp.resolve({ content: [] })
  await followUp.promise
  expect(replies).toEqual([
    { jsonrpc: '2.0', id: 16, error: expect.objectContaining({ code: -32000 }) },
    { jsonrpc: '2.0', id: 17, result: { content: [] } }
  ])
  host.dispose()
})
