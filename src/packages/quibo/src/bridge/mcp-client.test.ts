import { randomUUID } from 'node:crypto'
import { createServer, type Server as HttpServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { connectMessagesClient, McpToolError, type MessagesClient } from './mcp-client'

const row = {
  id: 'f-1',
  sender: 'worker',
  recipient: 'quibo',
  ticket: 'ET-9901',
  text: 'done',
  urgent: false,
  created_at: '2026-12-19T00:00:00Z',
  read_at: null,
  reply_to: null
}
const calls: unknown[] = []
let http: HttpServer
let client: MessagesClient

function answer(name: string): { text: string; isError?: boolean } {
  if (name === 'check_inbox' || name === 'check') {
    return { text: JSON.stringify([row]) }
  }
  if (name === 'ack') {
    return { text: 'not one of your messages', isError: true }
  }
  return { text: 'stored f-2' }
}

beforeAll(async () => {
  const mcp = new Server({ name: 'mock', version: '1' }, { capabilities: { tools: {} } })
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    calls.push([params.name, params.arguments])
    const { text, isError } = answer(params.name)
    return { content: [{ type: 'text', text }], isError }
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID })
  await mcp.connect(transport)
  http = createServer((request, response) => void transport.handleRequest(request, response))
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') {
    throw new Error('mock server has no port')
  }
  client = await connectMessagesClient({
    transport: 'http',
    url: `http://127.0.0.1:${address.port}/mcp`
  })
})

afterAll(async () => {
  await client.close()
  http.closeAllConnections()
  http.close()
})

it('speaks the message tool contract', async () => {
  await expect(client.sendMessage({ to: 'worker', text: 'ET-9901 go' })).resolves.toEqual({
    id: 'f-2'
  })
  await expect(client.checkInbox()).resolves.toEqual([row])
  await expect(client.check(9999)).resolves.toEqual([row])
  await expect(client.reply('f-1', 'ok')).resolves.toEqual({ id: 'f-2' })
  await expect(client.ack('f-9')).rejects.toThrow(McpToolError)
  expect(calls).toEqual([
    ['send_message', { to: 'worker', text: 'ET-9901 go' }],
    ['check_inbox', {}],
    ['check', { wait_seconds: 600 }],
    ['reply', { id: 'f-1', text: 'ok' }],
    ['ack', { id: 'f-9' }]
  ])
})

it('refuses a malformed recipient before anything reaches the server', async () => {
  const before = calls.length
  await expect(client.sendMessage({ to: 'worker 1; drop', text: 'x' })).rejects.toThrow(
    McpToolError
  )
  expect(calls).toHaveLength(before)
})
