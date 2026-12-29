import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { JSONRPCMessageSchema, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { HttpBridge } from './mcp-http-bridge'
import type { HttpConnection } from './mcp-http-bridge-protocol'

const Address = z.object({ port: z.number() })

describe('HttpBridge sessions left on the server', () => {
  const open = new Set<string>()
  let opened = 0
  let refuse: (method: string) => number | null = () => null
  let fixedSessionId: string | null = null
  let holdInitializeAnswer = false
  let beforeInitializeAnswer: Promise<void> | null = null
  let streamToolCall = false
  let interruptedResponse: (() => void) | undefined
  let bridge: Promise<void>
  let shutdown: () => void
  let agent: InMemoryTransport
  let answers: JSONRPCMessage[] = []
  let nextId = 1

  // Keeps each session until a DELETE ends it, as a Streamable HTTP server does.
  const server = createServer(async (req, res) => {
    const session = String(req.headers['mcp-session-id'] ?? '')
    if (req.method === 'DELETE') {
      res.writeHead(open.delete(session) ? 200 : 404).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const message = JSONRPCMessageSchema.parse(JSON.parse(await text(req)))
    const method = 'method' in message ? message.method : ''
    if (method !== 'initialize' && !open.has(session)) {
      res.writeHead(404).end()
      return
    }
    const refusal = refuse(method)
    if (refusal !== null) {
      res.writeHead(refusal).end()
      return
    }
    if (!('id' in message)) {
      res.writeHead(202).end()
      return
    }
    if (streamToolCall && method === 'tools/call') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"tool","progress":1}}\n\n'
      )
      interruptedResponse = () => res.destroy()
      return
    }
    const type = { 'content-type': 'application/json' }
    if (method !== 'initialize') {
      res.writeHead(200, type)
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
      return
    }
    const created = fixedSessionId ?? randomUUID()
    opened += 1
    open.add(created)
    await beforeInitializeAnswer
    res.writeHead(200, { ...type, 'mcp-session-id': created })
    if (holdInitializeAnswer) {
      res.flushHeaders()
      return
    }
    const result = { protocolVersion: '2025-11-25' }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })

  async function ask(method: string): Promise<JSONRPCMessage> {
    const id = nextId++
    await agent.send({ jsonrpc: '2.0', id, method, params: {} })
    return vi.waitFor(() => {
      const answer = answers.find((message) => 'id' in message && message.id === id)
      expect(answer).toBeDefined()
      return JSONRPCMessageSchema.parse(answer)
    })
  }

  beforeEach(async () => {
    open.clear()
    opened = 0
    answers = []
    refuse = () => null
    fixedSessionId = null
    holdInitializeAnswer = false
    beforeInitializeAnswer = null
    streamToolCall = false
    interruptedResponse = undefined
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `http://127.0.0.1:${Address.parse(server.address()).port}/mcp`
    const connection: HttpConnection & { on: true } = { on: true, url, headers: {} }
    const [client, stdio] = InMemoryTransport.createLinkedPair()
    agent = client
    agent.onmessage = (message) => answers.push(message)
    await agent.start()
    const ended = Promise.withResolvers<void>()
    shutdown = ended.resolve
    bridge = new HttpBridge(stdio, connection, async () => connection).run(ended.promise)
    await ask('initialize')
    await agent.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(await ask('ping')).toHaveProperty('result')
  })

  afterEach(async () => {
    shutdown()
    await bridge
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  })

  it('ends the old session when a refused call opens a new one', async () => {
    refuse = (method) => (method === 'tools/call' ? 403 : null)
    for (let call = 0; call < 5; call += 1) {
      expect(await ask('tools/call')).toHaveProperty('error')
    }
    expect(opened).toBe(6)
    await vi.waitFor(() => expect(open.size).toBe(1))
  })

  it('answers only the tool call whose response stream drops without a resume ID', async () => {
    streamToolCall = true
    const affected = nextId
    const [answer] = await Promise.all([
      ask('tools/call'),
      (async () => {
        await vi.waitFor(() =>
          expect(answers).toContainEqual({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken: 'tool', progress: 1 }
          })
        )
        expect(await ask('ping')).toHaveProperty('result')
        interruptedResponse?.()
      })()
    ])
    expect(answer).toEqual({
      jsonrpc: '2.0',
      id: affected,
      error: {
        code: -32000,
        message:
          'The MCP response stream ended before a reply. The server may have run the request.'
      }
    })
    expect(await ask('ping')).toHaveProperty('result')
    expect(opened).toBe(1)
  })

  it('ends a new session whose handshake fails', async () => {
    const refusals = new Map([
      ['tools/call', 403],
      ['notifications/initialized', 503]
    ])
    refuse = (method) => refusals.get(method) ?? null
    for (let call = 0; call < 5; call += 1) {
      expect(await ask('tools/call')).toHaveProperty('error')
    }
    expect(opened).toBe(6)
    await vi.waitFor(() => expect(open.size).toBe(1))
  })

  it('keeps the live session on a server that gives every session the same id', async () => {
    fixedSessionId = 'fixed'
    // The first refusal moves the bridge from its unique id to the fixed one.
    refuse = (method) => (method === 'tools/call' ? 403 : null)
    for (let call = 0; call < 5; call += 1) {
      expect(await ask('tools/call')).toHaveProperty('error')
      expect(await ask('ping')).toHaveProperty('result')
    }
    expect(opened).toBe(6)
    expect(open).toContain('fixed')
  })

  it('ends a session that is still opening at shutdown', async () => {
    refuse = (method) => (method === 'tools/call' ? 403 : null)
    holdInitializeAnswer = true
    await agent.send({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: {} })
    await vi.waitFor(() => expect(open.size).toBe(2))
    shutdown()
    await bridge
    expect([...open]).toEqual([])
  })

  it('ends a session the server had not answered yet at shutdown', async () => {
    refuse = (method) => (method === 'tools/call' ? 403 : null)
    const answer = Promise.withResolvers<void>()
    beforeInitializeAnswer = answer.promise
    await agent.send({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: {} })
    await vi.waitFor(() => expect(open.size).toBe(2))
    shutdown()
    // The current session ends first; the new one has no id to end until the answer below.
    await vi.waitFor(() => expect(open.size).toBe(1))
    answer.resolve()
    await bridge
    expect([...open]).toEqual([])
  })
})
