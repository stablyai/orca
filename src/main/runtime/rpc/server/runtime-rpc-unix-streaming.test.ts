import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { createConnection, type Socket } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeService } from '../../orca-runtime'
import '../../orchestration/db/contract-constants'
import '../../orchestration/db/messages/mailbox-routing-page'
import '../../orchestration/db/dispatch-row-writer'
import '../../orchestration/db/attempt-outcome-projection'
import { defineMethod, defineStreamingMethod } from '../core'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { sendRequest, waitFor } from './runtime-rpc-test-harness'

type StreamProbe = {
  binary: Uint8Array[]
  aborted: boolean
  /** Held pending so the idle-accounting test can observe an in-flight unary dispatch. */
  unaryHold?: Promise<void>
  /** Set when the per-connection subscription cleanup runs on Unix socket close. */
  cleanupRan?: boolean
  /** Emits one more event after the streaming handler has already returned. */
  lateEmit?: () => void
}

function createProbeMethods(probe: StreamProbe) {
  return [
    defineMethod({
      name: 'test.echo',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({ value: z.string() }),
      handler: async (params) => ({ echoed: params.value })
    }),
    defineStreamingMethod({
      name: 'test.stream',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({ frames: z.number() }),
      handler: async (params, ctx, emit) => {
        for (let seq = 0; seq < params.frames; seq += 1) {
          ctx.sendBinary?.(new Uint8Array([seq + 1, 0xff]))
          emit({ type: 'frame', seq })
        }
        await new Promise<void>((resolve) => {
          if (ctx.signal?.aborted) {
            probe.aborted = true
            resolve()
            return
          }
          ctx.signal?.addEventListener(
            'abort',
            () => {
              probe.aborted = true
              resolve()
            },
            { once: true }
          )
        })
      }
    }),
    defineStreamingMethod({
      name: 'test.echoStreamId',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({}),
      handler: async (_params, ctx, emit) => {
        emit({ type: 'streamId', connectionId: ctx.connectionId ?? null })
      }
    }),
    defineMethod({
      name: 'test.slowUnary',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({}),
      handler: async () => {
        await probe.unaryHold
        return { done: true }
      }
    }),
    defineMethod({
      name: 'test.unaryConnId',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({}),
      handler: async (_params, ctx) => ({ connectionId: ctx.connectionId ?? null })
    }),
    defineStreamingMethod({
      name: 'test.regCleanup',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({}),
      handler: async (_params, ctx, emit) => {
        ctx.runtime.registerSubscriptionCleanup(
          'test-conn-cleanup',
          () => {
            probe.cleanupRan = true
          },
          ctx.connectionId
        )
        emit({ type: 'registered' })
      }
    }),
    defineStreamingMethod({
      name: 'test.lateEmit',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({}),
      handler: async (_params, _ctx, emit) => {
        probe.lateEmit = () => emit({ type: 'late' })
        emit({ type: 'early' })
      }
    })
  ]
}

type StreamClient = {
  socket: Socket
  frames: Record<string, unknown>[]
  binary: Uint8Array[]
}

// Streaming sockets stay open across many frames; keepalive frames carry no data.
function openStreamClient(endpoint: string): StreamClient {
  const frames: Record<string, unknown>[] = []
  const binary: Uint8Array[] = []
  const socket = createConnection(endpoint)
  let buffer = ''
  socket.on('error', () => {})
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const raw = buffer.slice(0, newlineIndex).trim()
      buffer = buffer.slice(newlineIndex + 1)
      if (raw) {
        const frame: Record<string, unknown> = JSON.parse(raw)
        if (frame._keepalive === true) {
          // Keepalive only.
        } else if (typeof frame.binary === 'string') {
          binary.push(new Uint8Array(Buffer.from(frame.binary, 'base64')))
        } else {
          frames.push(frame)
        }
      }
      newlineIndex = buffer.indexOf('\n')
    }
  })
  return { socket, frames, binary }
}

function writeRequest(client: StreamClient, request: Record<string, unknown>): void {
  client.socket.on('connect', () => {
    client.socket.write(`${JSON.stringify(request)}\n`)
  })
}

async function startProbeServer(probe: StreamProbe): Promise<{
  endpoint: string
  authToken: string
  server: OrcaRuntimeRpcServer
  stop: () => Promise<void>
}> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-stream-'))
  const runtime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({
    runtime,
    methods: createProbeMethods(probe),
    userDataPath
  })
  await server.start()
  const metadata = readRuntimeMetadata(userDataPath)
  if (!metadata) {
    throw new Error('runtime metadata missing')
  }
  return {
    endpoint: metadata.transports[0]!.endpoint,
    authToken: metadata.authToken!,
    server,
    stop: () => server.stop()
  }
}

function connectionIdOf(frame: Record<string, unknown>): unknown {
  const result = frame.result
  if (typeof result !== 'object' || result === null || !('connectionId' in result)) {
    return undefined
  }
  return result.connectionId
}

function resultTypeOf(frame: Record<string, unknown>): unknown {
  const result = frame.result
  if (typeof result !== 'object' || result === null || !('type' in result)) {
    return undefined
  }
  return result.type
}

describe('unix socket streaming dispatch', () => {
  it('delivers streaming events and binary frames, then aborts on client disconnect', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const client = openStreamClient(endpoint)
    writeRequest(client, {
      id: 'stream_1',
      authToken,
      method: 'test.stream',
      params: { frames: 3 },
      stream: true
    })

    await waitFor(() => client.frames.length >= 3 && client.binary.length >= 3)
    expect(client.frames.map((frame) => frame.result)).toEqual([
      { type: 'frame', seq: 0 },
      { type: 'frame', seq: 1 },
      { type: 'frame', seq: 2 }
    ])
    expect(client.frames.every((frame) => frame.streaming === true)).toBe(true)
    expect(client.binary.map((bytes) => Array.from(bytes))).toEqual([
      [1, 255],
      [2, 255],
      [3, 255]
    ])

    client.socket.end()
    await waitFor(() => probe.aborted)
    await stop()
  })

  it('keeps unary requests working on the same server', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const response = await sendRequest(endpoint, {
      id: 'req_1',
      authToken,
      method: 'test.echo',
      params: { value: 'hello' }
    })
    expect(response).toMatchObject({ id: 'req_1', ok: true, result: { echoed: 'hello' } })
    await stop()
  })

  it('treats stream:true on a unary method as a plain unary call', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const response = await sendRequest(endpoint, {
      id: 'req_2',
      authToken,
      method: 'test.echo',
      params: { value: 'x' },
      stream: true
    })
    expect(response).toMatchObject({ id: 'req_2', ok: true, result: { echoed: 'x' } })
    await stop()
  })

  it('refuses a streaming method without the stream opt-in', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const response = await sendRequest(endpoint, {
      id: 'req_3',
      authToken,
      method: 'test.stream',
      params: { frames: 1 }
    })
    expect(response).toMatchObject({
      id: 'req_3',
      ok: false,
      error: { code: 'method_not_supported' }
    })
    await stop()
  })

  it('rejects a stream request with the wrong auth token', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, stop } = await startProbeServer(probe)

    const client = openStreamClient(endpoint)
    writeRequest(client, {
      id: 'stream_2',
      authToken: 'wrong',
      method: 'test.stream',
      params: { frames: 1 },
      stream: true
    })
    await waitFor(() => client.frames.length >= 1)
    expect(client.frames[0]).toMatchObject({
      id: 'stream_2',
      ok: false,
      error: { code: 'unauthorized' }
    })
    client.socket.end()
    await stop()
  })

  it('gives each Unix streaming connection a distinct connectionId', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const client1 = openStreamClient(endpoint)
    const client2 = openStreamClient(endpoint)
    writeRequest(client1, {
      id: 'stream_id_1',
      authToken,
      method: 'test.echoStreamId',
      params: {},
      stream: true
    })
    writeRequest(client2, {
      id: 'stream_id_2',
      authToken,
      method: 'test.echoStreamId',
      params: {},
      stream: true
    })

    await waitFor(() => client1.frames.length >= 1 && client2.frames.length >= 1)
    const id1 = connectionIdOf(client1.frames[0]!)
    const id2 = connectionIdOf(client2.frames[0]!)
    expect(typeof id1).toBe('string')
    expect(id1).not.toBe(id2)
    client1.socket.end()
    client2.socket.end()
    await stop()
  })

  it('tracks unary Unix requests for idle-exit accounting', async () => {
    let releaseUnary: () => void = () => {}
    const unaryHold = new Promise<void>((resolve) => {
      releaseUnary = resolve
    })
    const probe: StreamProbe = { binary: [], aborted: false, unaryHold }
    const { endpoint, authToken, server, stop } = await startProbeServer(probe)

    const pending = sendRequest(endpoint, {
      id: 'slow_1',
      authToken,
      method: 'test.slowUnary',
      params: {}
    })
    await waitFor(() => server.readClientActivity().requestsInFlight >= 1)
    releaseUnary()
    await pending
    await waitFor(() => server.readClientActivity().requestsInFlight === 0)
    await stop()
  })

  it('answers invalid stream params with an error frame', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const client = openStreamClient(endpoint)
    writeRequest(client, {
      id: 'stream_3',
      authToken,
      method: 'test.stream',
      params: { frames: 'nope' },
      stream: true
    })
    await waitFor(() => client.frames.length >= 1)
    expect(client.frames[0]).toMatchObject({
      id: 'stream_3',
      ok: false,
      error: { code: 'invalid_argument' }
    })
    client.socket.end()
    await stop()
  })

  it('forwards the connectionId to unary dispatch', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const response = await sendRequest(endpoint, {
      id: 'req_conn',
      authToken,
      method: 'test.unaryConnId',
      params: {}
    })
    expect(response).toMatchObject({ id: 'req_conn', ok: true })
    // Unary dispatch must carry the same connection identity the streaming path uses.
    const connectionId = connectionIdOf(response)
    expect(typeof connectionId).toBe('string')
    await stop()
  })

  it('cleans up per-connection subscriptions when the Unix socket closes', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const client = openStreamClient(endpoint)
    writeRequest(client, {
      id: 'stream_cleanup',
      authToken,
      method: 'test.regCleanup',
      params: {},
      stream: true
    })
    await waitFor(() => client.frames.length >= 1)
    // The handler returned, but its subscription is keyed to this connection; closing the socket
    // must run the cleanup, matching the WebSocket onClose path.
    client.socket.end()
    await waitFor(() => probe.cleanupRan === true)
    await stop()
  })

  it('keeps a streaming dispatch alive after its handler returns', async () => {
    const probe: StreamProbe = { binary: [], aborted: false }
    const { endpoint, authToken, stop } = await startProbeServer(probe)

    const client = openStreamClient(endpoint)
    writeRequest(client, {
      id: 'stream_late',
      authToken,
      method: 'test.lateEmit',
      params: {},
      stream: true
    })
    await waitFor(() => client.frames.some((frame) => resultTypeOf(frame) === 'early'))
    // The handler has returned; a callback-backed subscription must still be able to emit.
    probe.lateEmit?.()
    await waitFor(() => client.frames.some((frame) => resultTypeOf(frame) === 'late'))
    client.socket.end()
    await stop()
  })
})
