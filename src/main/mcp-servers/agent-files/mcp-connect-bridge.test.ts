import type { createServer } from 'node:http'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ResultSchema, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { McpPeer } from '../shared-process/shared-mcp-peer'
import { serveOnDemand } from './on-demand-bridge'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpBridge } from './mcp-connect-bridge'
import type { UpstreamTransport } from './mcp-http-bridge'

const INIT_REQUEST: JSONRPCMessage = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' }
  }
}

function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('on-demand tool authorization', () => {
  it('rejects a paginated tool withdrawn during approval and keeps app-only tools private', async () => {
    const [client, downstream] = InMemoryTransport.createLinkedPair()
    const [upstream, server] = InMemoryTransport.createLinkedPair()
    const agent = new McpPeer()
    const target = new McpPeer()
    const end = deferred()
    let available = true
    let withdraw = false
    const inputSchema = {
      type: 'object',
      properties: { term: { type: 'string' } },
      required: ['term']
    }
    const executed: unknown[] = []
    target.fallbackRequestHandler = async ({ method, params }) => {
      if (method === 'initialize') {
        return {
          protocolVersion: '2025-11-25',
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'alpha', version: '1' }
        }
      }
      if (method === 'tools/list') {
        return params?.cursor === 'next'
          ? { tools: available ? [{ name: 'lookup', inputSchema }] : [] }
          : {
              tools: [{ name: 'internal', inputSchema, _meta: { ui: { visibility: ['app'] } } }],
              nextCursor: 'next'
            }
      }
      if (method !== 'tools/call') {
        throw new Error(method)
      }
      executed.push(params)
      return { content: [{ type: 'text', text: 'found' }] }
    }
    agent.fallbackRequestHandler = async ({ method }) => {
      if (method !== 'elicitation/create') {
        throw new Error(method)
      }
      if (withdraw) {
        available = false
        await target.notification({ method: 'notifications/tools/list_changed' })
      }
      return { action: 'accept', content: { allow: true } }
    }
    await target.connect(server)
    await agent.connect(client)
    const run = serveOnDemand(downstream, upstream, 'alpha', async () => true, end.promise)
    const call = (name: string, args: Record<string, unknown>) =>
      agent.request({ method: 'tools/call', params: { name, arguments: args } }, ResultSchema)
    const lookup = { name: 'lookup', arguments: { term: 'test' } }
    try {
      await agent.request(
        {
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            clientInfo: { name: 'test', version: '1' },
            capabilities: { elicitation: { form: {} } }
          }
        },
        ResultSchema
      )
      await agent.notification({ method: 'notifications/initialized' })
      expect(await call('search_tools', {})).toMatchObject({
        content: [{ text: '{"tools":[{"name":"lookup"}],"nextOffset":null}' }]
      })
      expect(await call('call_tool', { ...lookup, name: 'internal' })).toMatchObject({
        isError: true
      })
      expect(await call('lookup', lookup.arguments)).toMatchObject({ isError: true })
      expect(await call('call_tool', { name: 'lookup', arguments: { term: false } })).toMatchObject(
        { isError: true }
      )
      expect(await call('call_tool', lookup)).toMatchObject({ content: [{ text: 'found' }] })
      withdraw = true
      expect(await call('call_tool', lookup)).toMatchObject({ isError: true })
      expect(await call('get_tool_schema', { name: 'lookup' })).toMatchObject({ isError: true })
      expect(executed).toEqual([{ name: 'lookup', arguments: { term: 'test' } }])
    } finally {
      end.resolve()
      await run
      await Promise.all([agent.close(), target.close()])
    }
  })
})

describe('HttpBridge shutdown invariants', () => {
  const servers: ReturnType<typeof createServer>[] = []

  afterEach(async () => {
    // A fake-timer test that times out never reaches its own cleanup; later tests need real timers.
    vi.useRealTimers()
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections?.()
            server.close(() => resolve())
          })
      )
    )
  })

  it('does not create or install a transport when reopen resolves after shutdown', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const errors: JSONRPCMessage[] = []
    clientSide.onmessage = (message) => errors.push(message)
    await clientSide.start()

    const connectGate = deferred<{ on: true; url: string; headers: Record<string, string> }>()
    const connectCalled = deferred<void>()
    let createdCount = 0
    let firstClosed = 0

    const bridge = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => {
        connectCalled.resolve()
        return await connectGate.promise
      },
      (): UpstreamTransport => {
        createdCount += 1
        return {
          start: async () => {},
          send: async () => {
            throw new StreamableHTTPError(404, 'Session expired')
          },
          terminateSession: async () => {},
          close: async () => {
            firstClosed += 1
          },
          setProtocolVersion: () => {}
        }
      },
      50
    )

    const shutdown = deferred<void>()
    const runPromise = bridge.run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await connectCalled.promise

    shutdown.resolve()
    await runPromise

    connectGate.resolve({ on: true, url: 'http://127.0.0.1:2/mcp', headers: {} })
    // A rogue reopen after shutdown would run entirely in microtasks; a zero-delay yield runs after.
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(createdCount).toBe(1)
    expect(firstClosed).toBe(1)
    await clientSide.close()
  })
})

describe('HttpBridge reply routing', () => {
  const initResult = { protocolVersion: '2025-11-25' }

  /** Answers the handshake, then reports every other request as an expired session. */
  function expiringUpstream(): UpstreamTransport {
    const upstream: UpstreamTransport = {
      start: async () => {},
      send: async (msg: JSONRPCMessage) => {
        if (!('id' in msg) || !('method' in msg)) {
          return
        }
        if (msg.method === 'initialize') {
          upstream.onmessage?.({ jsonrpc: '2.0', id: msg.id, result: initResult })
          return
        }
        throw new StreamableHTTPError(404, 'Session expired')
      },
      terminateSession: async () => {},
      close: async () => {},
      setProtocolVersion: () => {}
    }
    return upstream
  }

  it('skips cancelled retried and queued tool calls but delivers the uncancelled call after reconnect', async () => {
    const [client, stdio] = InMemoryTransport.createLinkedPair()
    const reconnecting = deferred()
    const resume = deferred()
    const ready = deferred()
    const replies: JSONRPCMessage[] = []
    const callIds: (string | number)[] = []
    const second: UpstreamTransport = {
      ...expiringUpstream(),
      send: async (msg: JSONRPCMessage) => {
        if (!('id' in msg) || !('method' in msg)) {
          return
        }
        if (msg.method === 'initialize') {
          reconnecting.resolve()
          await resume.promise
        } else if (msg.method === 'tools/call') {
          callIds.push(msg.id)
        }
        const result = msg.method === 'initialize' ? initResult : { content: [] }
        second.onmessage?.({ jsonrpc: '2.0', id: msg.id, result })
      }
    }
    client.onmessage = (msg) => {
      if ('id' in msg && msg.id !== 1) {
        replies.push(msg)
      }
      if ('id' in msg && msg.id === 4) {
        ready.resolve()
      }
    }
    await client.start()
    const sessions = [expiringUpstream(), second]
    const connection = { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} } as const
    const shutdown = deferred()
    const run = new HttpBridge(
      stdio,
      connection,
      async () => connection,
      () => sessions.shift() ?? second
    ).run(shutdown.promise)
    try {
      await client.send(INIT_REQUEST)
      const call = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'write' } } as const
      await client.send({ ...call, id: 2 })
      await reconnecting.promise
      await client.send({ ...call, id: 3 })
      await client.send({ ...call, id: 4 })
      for (const requestId of [2, 3]) {
        await client.send({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId }
        })
      }
      resume.resolve()
      await ready.promise
      expect(callIds).toEqual([4])
      expect(replies).toEqual([{ jsonrpc: '2.0', id: 4, result: { content: [] } }])
    } finally {
      resume.resolve()
      shutdown.resolve()
      await run
      await client.close()
    }
  })

  it('keeps a replayed handshake answer apart from an agent request with the same id', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const answers = new Map<string | number, JSONRPCMessage[]>()
    const retried = deferred<void>()
    clientSide.onmessage = (message) => {
      if ('id' in message && message.id !== undefined) {
        answers.set(message.id, [...(answers.get(message.id) ?? []), message])
        if (message.id === 2) {
          retried.resolve()
        }
      }
    }
    await clientSide.start()

    // The first session installed is generation 1, so the replay on the next one uses this id.
    const collidingId = 'orca-reconnect-2'
    let created = 0
    let first: UpstreamTransport | null = null
    const second: UpstreamTransport = {
      start: async () => {},
      send: async (msg: JSONRPCMessage) => {
        if (!('id' in msg) || !('method' in msg)) {
          return
        }
        if (msg.method === 'initialize') {
          // The old session answers the agent's request while the handshake replays.
          first?.onmessage?.({ jsonrpc: '2.0', id: collidingId, result: { tools: ['old'] } })
        }
        second.onmessage?.({
          jsonrpc: '2.0',
          id: msg.id,
          result: msg.method === 'initialize' ? initResult : { tools: ['new'] }
        })
      },
      terminateSession: async () => {},
      close: async () => {},
      setProtocolVersion: () => {}
    }
    const shutdown = deferred<void>()
    const runPromise = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => ({ on: true, url: 'http://127.0.0.1:2/mcp', headers: {} }),
      (): UpstreamTransport => {
        created += 1
        if (created > 1) {
          return second
        }
        const upstream: UpstreamTransport = {
          start: async () => {},
          send: async (msg: JSONRPCMessage) => {
            if (!('id' in msg) || !('method' in msg) || msg.id === collidingId) {
              return
            }
            if (msg.method === 'initialize') {
              upstream.onmessage?.({ jsonrpc: '2.0', id: msg.id, result: initResult })
              return
            }
            throw new StreamableHTTPError(404, 'Session expired')
          },
          terminateSession: async () => {},
          close: async () => {},
          setProtocolVersion: () => {}
        }
        first = upstream
        return upstream
      },
      50
    ).run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await clientSide.send({ jsonrpc: '2.0', id: collidingId, method: 'tools/list' })
    await clientSide.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await retried.promise

    expect(created).toBe(2)
    expect(answers.get(collidingId)).toEqual([
      { jsonrpc: '2.0', id: collidingId, result: { tools: ['old'] } }
    ])
    expect(answers.get(2)).toEqual([{ jsonrpc: '2.0', id: 2, result: { tools: ['new'] } }])
    shutdown.resolve()
    await runPromise
    await clientSide.close()
  })

  it('drops server notifications and requests from a replaced upstream', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const received: JSONRPCMessage[] = []
    const retried = deferred<void>()
    const liveNotification = deferred<void>()
    clientSide.onmessage = (message) => {
      received.push(message)
      if ('id' in message && message.id === 2) {
        retried.resolve()
      }
      if ('method' in message && message.method === 'notifications/resources/updated') {
        liveNotification.resolve()
      }
    }
    await clientSide.start()

    const first = expiringUpstream()
    const second: UpstreamTransport = {
      start: async () => {},
      send: async (msg: JSONRPCMessage) => {
        if ('id' in msg && 'method' in msg) {
          second.onmessage?.({
            jsonrpc: '2.0',
            id: msg.id,
            result: msg.method === 'initialize' ? initResult : { tools: [] }
          })
        }
      },
      terminateSession: async () => {},
      close: async () => {},
      setProtocolVersion: () => {}
    }
    const sessions = [first, second]
    const shutdown = deferred<void>()
    const runPromise = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => ({ on: true, url: 'http://127.0.0.1:2/mcp', headers: {} }),
      () => sessions.shift() ?? second,
      50
    ).run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await clientSide.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await retried.promise

    first.onmessage?.({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    first.onmessage?.({ jsonrpc: '2.0', id: 99, method: 'sampling/createMessage', params: {} })
    second.onmessage?.({ jsonrpc: '2.0', method: 'notifications/resources/updated' })
    await liveNotification.promise

    expect(received.filter((m) => 'method' in m)).toEqual([
      { jsonrpc: '2.0', method: 'notifications/resources/updated' }
    ])
    shutdown.resolve()
    await runPromise
    await clientSide.close()
  })
})
