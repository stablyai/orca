import { createServer } from 'node:http'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  isJSONRPCNotification,
  isJSONRPCRequest,
  type JSONRPCMessage
} from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpBridge } from './mcp-connect-bridge'
import type { UpstreamTransport } from './mcp-http-bridge'
import { createHttpTransport, HANDSHAKE_TIMEOUT_MS } from './mcp-http-bridge-protocol'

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

function readRequestId(raw: string): string | number {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed === 'object' && parsed !== null && 'id' in parsed) {
    const id = parsed.id
    if (typeof id === 'string' || typeof id === 'number') {
      return id
    }
  }
  throw new Error(`Expected JSON-RPC id in request: ${raw}`)
}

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

  it('bounds terminateSession and aborts a stalled DELETE on shutdown', async () => {
    const deleteReceived = deferred<void>()
    const deleteClosed = deferred<void>()

    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        const chunks: Buffer[] = []
        req.on('data', (chunk) => chunks.push(chunk))
        req.on('end', () => {
          const id = readRequestId(Buffer.concat(chunks).toString('utf8'))
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 'test-session'
          })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: '2025-11-25',
                capabilities: {},
                serverInfo: { name: 'stub', version: '1' }
              }
            })
          )
        })
        return
      }
      if (req.method === 'DELETE') {
        deleteReceived.resolve()
        req.on('close', () => deleteClosed.resolve())
        // Intentionally stall without responding to simulate an unresponsive upstream.
        return
      }
      res.writeHead(405).end()
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP server address')
    }
    const url = `http://127.0.0.1:${address.port}/mcp`

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const initAnswered = deferred<JSONRPCMessage>()
    clientSide.onmessage = (message) => initAnswered.resolve(message)
    await clientSide.start()

    const shutdown = deferred<void>()
    const bridge = new HttpBridge(
      serverSide,
      { on: true, url, headers: {} },
      async () => ({ on: true, url, headers: {} }),
      undefined,
      50
    )
    const runPromise = bridge.run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await initAnswered.promise

    shutdown.resolve()
    await deleteReceived.promise
    await runPromise
    await deleteClosed.promise
    await clientSide.close()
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

  it('closes an in-flight reopening transport and aborts replayHandshake on shutdown', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const initAnswered = deferred<JSONRPCMessage>()
    clientSide.onmessage = (message) => {
      if ('id' in message && message.id === 1) {
        initAnswered.resolve(message)
      }
    }
    await clientSide.start()

    const replayStarted = deferred<void>()
    let secondClosed = 0
    let createdCount = 0

    const bridge = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => ({ on: true, url: 'http://127.0.0.1:2/mcp', headers: {} }),
      (): UpstreamTransport => {
        createdCount += 1
        if (createdCount === 1) {
          let calls = 0
          const first: UpstreamTransport = {
            start: async () => {},
            send: async (msg: JSONRPCMessage) => {
              calls += 1
              if (calls === 1 && 'id' in msg && msg.id !== undefined) {
                first.onmessage?.({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { protocolVersion: '2025-11-25' }
                })
                return
              }
              throw new StreamableHTTPError(404, 'Session expired')
            },
            terminateSession: async () => {},
            close: async () => {},
            setProtocolVersion: () => {}
          }
          return first
        }
        const second: UpstreamTransport = {
          start: async () => {},
          send: async () => {
            replayStarted.resolve()
            // Never answer the replayed handshake; shutdown must abort without waiting 30s.
          },
          terminateSession: async () => {},
          close: async () => {
            secondClosed += 1
          },
          setProtocolVersion: () => {}
        }
        return second
      },
      50
    )

    const shutdown = deferred<void>()
    const runPromise = bridge.run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await initAnswered.promise

    await clientSide.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await replayStarted.promise

    shutdown.resolve()
    await runPromise

    expect(createdCount).toBe(2)
    expect(secondClosed).toBeGreaterThanOrEqual(1)
    await clientSide.close()
  })

  it.each(['initialize', 'notifications/initialized'])(
    'times out a stalled replayHandshake %s send without an unhandled rejection and unblocks reopening',
    async (stalled) => {
      vi.useFakeTimers()
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason)
      }
      process.on('unhandledRejection', onUnhandled)

      try {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
        const replies = new Map<string | number, ReturnType<typeof deferred<JSONRPCMessage>>>([
          [1, deferred<JSONRPCMessage>()],
          [2, deferred<JSONRPCMessage>()],
          [3, deferred<JSONRPCMessage>()]
        ])
        clientSide.onmessage = (message) => {
          if ('id' in message && message.id !== undefined) {
            replies.get(message.id)?.resolve(message)
          }
        }
        await clientSide.start()

        const secondSendStarted = deferred<void>()
        const secondSend = deferred<void>()
        let secondClosed = 0
        let createdCount = 0

        const bridge = new HttpBridge(
          serverSide,
          { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
          async () => ({ on: true, url: `http://127.0.0.1:${createdCount + 1}/mcp`, headers: {} }),
          (): UpstreamTransport => {
            createdCount += 1
            if (createdCount === 1) {
              const first: UpstreamTransport = {
                start: async () => {},
                send: async (msg: JSONRPCMessage) => {
                  if (!('id' in msg)) {
                    return
                  }
                  if ('method' in msg && msg.method === 'initialize') {
                    first.onmessage?.({
                      jsonrpc: '2.0',
                      id: msg.id,
                      result: { protocolVersion: '2025-11-25' }
                    })
                    return
                  }
                  throw new StreamableHTTPError(404, 'Session expired')
                },
                terminateSession: async () => {},
                close: async () => {},
                setProtocolVersion: () => {}
              }
              return first
            }
            if (createdCount === 2) {
              const second: UpstreamTransport = {
                start: async () => {},
                send: async (msg: JSONRPCMessage) => {
                  if (stalled !== 'initialize' && 'id' in msg && msg.id !== undefined) {
                    second.onmessage?.({
                      jsonrpc: '2.0',
                      id: msg.id,
                      result: { protocolVersion: '2025-11-25' }
                    })
                    return
                  }
                  secondSendStarted.resolve()
                  await secondSend.promise
                },
                terminateSession: async () => {},
                close: async () => {
                  secondClosed += 1
                  secondSend.reject(new DOMException('The operation was aborted.', 'AbortError'))
                },
                setProtocolVersion: () => {}
              }
              return second
            }
            const third: UpstreamTransport = {
              start: async () => {},
              send: async (msg: JSONRPCMessage) => {
                if ('id' in msg && msg.id !== undefined) {
                  third.onmessage?.({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result:
                      'method' in msg && msg.method === 'initialize'
                        ? { protocolVersion: '2025-11-25' }
                        : { tools: [] }
                  })
                }
              },
              terminateSession: async () => {},
              close: async () => {},
              setProtocolVersion: () => {}
            }
            return third
          },
          50
        )

        const shutdown = deferred<void>()
        const runPromise = bridge.run(shutdown.promise)

        await clientSide.send(INIT_REQUEST)
        await replies.get(1)!.promise
        await clientSide.send({ jsonrpc: '2.0', method: 'notifications/initialized' })

        await clientSide.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
        await secondSendStarted.promise

        await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS)

        const reply2 = await replies.get(2)!.promise
        expect('error' in reply2).toBe(true)
        expect(secondClosed).toBeGreaterThanOrEqual(1)

        await clientSide.send({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
        const reply3 = await replies.get(3)!.promise
        expect('result' in reply3).toBe(true)
        expect(createdCount).toBe(3)

        shutdown.resolve()
        await runPromise
        await clientSide.close()
        await vi.advanceTimersByTimeAsync(0)
        expect(unhandled).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandled)
        vi.useRealTimers()
      }
    }
  )

  it('does not emit an unhandled rejection when shutdown aborts an in-flight replayHandshake send', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
      const initAnswered = deferred<JSONRPCMessage>()
      clientSide.onmessage = (message) => {
        if ('id' in message && message.id === 1) {
          initAnswered.resolve(message)
        }
      }
      await clientSide.start()

      const replayStarted = deferred<void>()
      const secondSend = deferred<void>()
      let secondClosed = 0
      let createdCount = 0

      const bridge = new HttpBridge(
        serverSide,
        { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
        async () => ({ on: true, url: 'http://127.0.0.1:2/mcp', headers: {} }),
        (): UpstreamTransport => {
          createdCount += 1
          if (createdCount === 1) {
            let calls = 0
            const first: UpstreamTransport = {
              start: async () => {},
              send: async (msg: JSONRPCMessage) => {
                calls += 1
                if (calls === 1 && 'id' in msg && msg.id !== undefined) {
                  first.onmessage?.({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: { protocolVersion: '2025-11-25' }
                  })
                  return
                }
                throw new StreamableHTTPError(404, 'Session expired')
              },
              terminateSession: async () => {},
              close: async () => {},
              setProtocolVersion: () => {}
            }
            return first
          }
          const second: UpstreamTransport = {
            start: async () => {},
            send: async () => {
              replayStarted.resolve()
              await secondSend.promise
            },
            terminateSession: async () => {},
            close: async () => {
              secondClosed += 1
              secondSend.reject(new DOMException('The operation was aborted.', 'AbortError'))
            },
            setProtocolVersion: () => {}
          }
          return second
        },
        50
      )

      const shutdown = deferred<void>()
      const runPromise = bridge.run(shutdown.promise)

      await clientSide.send(INIT_REQUEST)
      await initAnswered.promise

      await clientSide.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      await replayStarted.promise

      shutdown.resolve()
      await runPromise
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(secondClosed).toBeGreaterThanOrEqual(1)
      expect(unhandled).toEqual([])
      await clientSide.close()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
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

  it('answers an agent request whose id starts with the reconnect prefix', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const answers: JSONRPCMessage[] = []
    const answered = deferred<void>()
    clientSide.onmessage = (message) => {
      answers.push(message)
      if ('id' in message && message.id === 'orca-reconnect-client') {
        answered.resolve()
      }
    }
    await clientSide.start()

    const upstream: UpstreamTransport = {
      start: async () => {},
      send: async (msg: JSONRPCMessage) => {
        if ('id' in msg && 'method' in msg) {
          upstream.onmessage?.({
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
    const shutdown = deferred<void>()
    const runPromise = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => ({ on: true, url: 'http://127.0.0.1:1/mcp', headers: {} }),
      () => upstream,
      50
    ).run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await clientSide.send({ jsonrpc: '2.0', id: 'orca-reconnect-client', method: 'tools/list' })
    await answered.promise

    expect(answers.at(-1)).toEqual({
      jsonrpc: '2.0',
      id: 'orca-reconnect-client',
      result: { tools: [] }
    })
    shutdown.resolve()
    await runPromise
    await clientSide.close()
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

  it('drops server notifications that arrive while shutdown ends the session', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const received: JSONRPCMessage[] = []
    const initialized = deferred<void>()
    clientSide.onmessage = (message) => {
      received.push(message)
      if ('id' in message && message.id === 1) {
        initialized.resolve()
      }
    }
    await clientSide.start()

    const terminating = deferred<void>()
    const terminated = deferred<void>()
    const upstream = expiringUpstream()
    upstream.terminateSession = async () => {
      terminating.resolve()
      await terminated.promise
    }
    const shutdown = deferred<void>()
    const runPromise = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => ({ on: true, url: 'http://127.0.0.1:1/mcp', headers: {} }),
      () => upstream,
      1000
    ).run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await initialized.promise
    shutdown.resolve()
    await terminating.promise
    upstream.onmessage?.({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    terminated.resolve()
    await runPromise

    expect(received.filter((m) => 'method' in m)).toEqual([])
    await clientSide.close()
  })

  it('forwards a server request the reopening upstream sends right after the replayed initialized notification', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const received: JSONRPCMessage[] = []
    const retried = deferred<void>()
    clientSide.onmessage = (message) => {
      received.push(message)
      if ('method' in message && message.method === 'roots/list' && 'id' in message) {
        void clientSide.send({ jsonrpc: '2.0', id: message.id, result: { roots: [] } })
      }
      if ('id' in message && message.id === 2) {
        retried.resolve()
      }
    }
    await clientSide.start()

    const rootsAnswered = deferred<JSONRPCMessage>()
    const second: UpstreamTransport = {
      start: async () => {},
      send: async (msg: JSONRPCMessage) => {
        if ('method' in msg && msg.method === 'notifications/initialized') {
          second.onmessage?.({ jsonrpc: '2.0', id: 'roots-1', method: 'roots/list' })
          return
        }
        if ('id' in msg && 'method' in msg) {
          second.onmessage?.({
            jsonrpc: '2.0',
            id: msg.id,
            result: msg.method === 'initialize' ? initResult : { tools: [] }
          })
          return
        }
        if ('id' in msg && msg.id === 'roots-1') {
          rootsAnswered.resolve(msg)
        }
      },
      terminateSession: async () => {},
      close: async () => {},
      setProtocolVersion: () => {}
    }
    const sessions = [expiringUpstream(), second]
    const shutdown = deferred<void>()
    const runPromise = new HttpBridge(
      serverSide,
      { on: true, url: 'http://127.0.0.1:1/mcp', headers: {} },
      async () => ({ on: true, url: 'http://127.0.0.1:2/mcp', headers: {} }),
      () => sessions.shift() ?? second,
      50
    ).run(shutdown.promise)

    await clientSide.send(INIT_REQUEST)
    await clientSide.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    await clientSide.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await retried.promise

    expect(received).toContainEqual({ jsonrpc: '2.0', id: 'roots-1', method: 'roots/list' })
    await expect(rootsAnswered.promise).resolves.toEqual({
      jsonrpc: '2.0',
      id: 'roots-1',
      result: { roots: [] }
    })
    shutdown.resolve()
    await runPromise
    await clientSide.close()
  })

  it('omits ambient cookies on POST, GET SSE, and DELETE requests from createHttpTransport', async () => {
    const seen: {
      method: string | undefined
      credentials: RequestCredentials | undefined
      authorization: string | null
    }[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers)
      seen.push({
        method: init?.method,
        credentials: init?.credentials,
        authorization: headers.get('authorization')
      })
      if (init?.method === 'POST') {
        const body: unknown = JSON.parse(String(init.body))
        if (isJSONRPCNotification(body) && body.method === 'notifications/initialized') {
          return new Response(null, { status: 202 })
        }
        if (!isJSONRPCRequest(body) || body.method !== 'initialize') {
          throw new Error('Expected a JSON-RPC initialize request')
        }
        return Response.json(
          {
            jsonrpc: '2.0',
            id: body.id,
            result: { protocolVersion: '2025-11-25' }
          },
          { headers: { 'mcp-session-id': 'sess-1' } }
        )
      }
      if (init?.method === 'GET') {
        return new Response(null, { status: 405 })
      }
      return new Response(null, { status: 204 })
    })

    try {
      const transport = createHttpTransport({
        on: true,
        url: 'https://mcp.example.com/app/mcp',
        headers: { Authorization: 'Bearer bridge-token' }
      })
      await transport.start()
      await transport.send(INIT_REQUEST)
      await transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      await vi.waitFor(() => expect(seen.some((entry) => entry.method === 'GET')).toBe(true))
      await transport.terminateSession()
      await transport.close()

      expect(seen).toEqual([
        { method: 'POST', credentials: 'omit', authorization: 'Bearer bridge-token' },
        { method: 'POST', credentials: 'omit', authorization: 'Bearer bridge-token' },
        { method: 'GET', credentials: 'omit', authorization: 'Bearer bridge-token' },
        { method: 'DELETE', credentials: 'omit', authorization: 'Bearer bridge-token' }
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
