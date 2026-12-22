import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { runComputerMcpServer } from './computer-mcp-server'

describe('computer MCP server', () => {
  it('takes no new tool call once a signal has started stopping its batches', async () => {
    const calls: string[] = []
    let finishBatch = (): void => {}
    const call = vi.fn(async (method: string) => {
      calls.push(method)
      if (method === 'computer.runSteps') {
        await new Promise<void>((resolve) => (finishBatch = resolve))
      }
      return { result: { results: [], timings: { stepMs: [] }, interrupted: 'user_stop' } }
    })
    const handlers = new Map<string, () => void>()
    const input = new PassThrough()
    const output = new PassThrough()
    const replies: { id?: number; result?: { isError?: boolean } }[] = []
    output.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n').filter(Boolean)) {
        replies.push(JSON.parse(line))
      }
    })
    const toolCall = (id: number): string =>
      `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'computer_batch', arguments: { app: 'Demo App', steps: [{ do: 'key', combo: 'Return' }] } } })}\n`

    const server = runComputerMcpServer({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the server only uses `call`.
      client: { call } as unknown as RuntimeClient,
      input,
      output,
      signals: {
        pid: 1,
        once: (signal, listener) => handlers.set(signal, listener),
        off: (signal) => handlers.delete(signal),
        kill: () => {}
      }
    })
    input.write(toolCall(1))
    await vi.waitFor(() => expect(calls).toEqual(['computer.runSteps']))
    handlers.get('SIGTERM')?.()
    input.write(toolCall(2))
    await vi.waitFor(() => expect(replies.some((reply) => reply.id === 2)).toBe(true))
    finishBatch()
    input.end()
    await server

    expect(calls.filter((method) => method === 'computer.runSteps')).toHaveLength(1)
    expect(replies.find((reply) => reply.id === 2)?.result?.isError).toBe(true)
  })
})
