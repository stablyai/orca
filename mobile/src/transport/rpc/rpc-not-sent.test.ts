import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connect } from './direct-rpc-connect'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import { isRpcNotSent } from './rpc-not-sent'
import { RpcClientRequestTracker } from './rpc-client-request-tracker'
import { RpcClientConnectionState } from './rpc-client-connection-state'
import type { FrameSend } from './rpc-frame-send'

vi.mock(
  '../encryption/direct-e2ee-framing-policy',
  () => import('./legacy-direct-framing-test-policy')
)

vi.mock('../encryption/e2ee', () => ({
  generateKeyPair: () => ({
    publicKey: new Uint8Array(32),
    secretKey: new Uint8Array(32)
  }),
  deriveSharedKey: () => new Uint8Array(32),
  publicKeyFromBase64: () => new Uint8Array(32),
  publicKeyToBase64: () => 'client-public-key',
  encrypt: (plaintext: string) => `encrypted:${plaintext}`,
  decrypt: (raw: string) => raw.replace(/^encrypted:/, ''),
  decryptBytes: (bytes: Uint8Array) => bytes
}))

vi.mock('../connection/mobile-runtime-capability-negotiation', () => ({
  negotiateMobileRuntimeCapabilities: (args: { onReady: () => void }) => args.onReady()
}))

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 3

  readonly CONNECTING = MockWebSocket.CONNECTING
  readonly OPEN = MockWebSocket.OPEN
  readonly CLOSED = MockWebSocket.CLOSED

  readyState = MockWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  sent: string[] = []
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED
  })

  constructor(readonly endpoint: string) {
    mockSockets.push(this)
  }

  throwOnSend = false

  send(payload: string): void {
    if (this.throwOnSend) {
      throw new Error('socket send threw mid-write')
    }
    this.sent.push(payload)
  }

  open(): void {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: payload })
  }

  drop(): void {
    this.close()
    this.onclose?.()
  }
}

const mockSockets: MockWebSocket[] = []
const originalWebSocket = globalThis.WebSocket

function connectAuthenticated(endpoint = 'ws://desktop.invalid'): {
  client: ReturnType<typeof connect>
  socket: MockWebSocket
} {
  const client = connect(endpoint, 'token', 'server-key')
  const socket = mockSockets[mockSockets.length - 1]!
  socket.open()
  socket.receive(JSON.stringify({ type: 'e2ee_ready' }))
  socket.receive('encrypted:{"type":"e2ee_authenticated"}')
  return { client, socket }
}

async function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error
  )
}

// Only a producer that refused the frame before any write may call a request not sent.
describe('direct not-sent producers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockSockets.length = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This socket fixture supplies the constructor, states, handlers, send and close consumed by the real client.
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.WebSocket = originalWebSocket
  })

  it('T-P3a / T-P3b: a frame the dead socket refused is not-sent, and settles before the forced close', async () => {
    const { client, socket } = connectAuthenticated()
    socket.readyState = MockWebSocket.CLOSED
    const error = await settle(client.sendRequest('terminal.send', { terminal: 't' }))
    expect(error).toMatchObject({ message: 'Connection interrupted' })
    expect(isRpcNotSent(error)).toBe(true)
    expect(isRpcDeliveryUnknown(error)).toBe(false)
    client.close()
  })

  it('T-P3-legacy / T-D35a: a send that throws mid-write is delivery-unknown, never not-sent', async () => {
    const { client, socket } = connectAuthenticated()
    // Let the handshake's own auth write go out first.
    await vi.advanceTimersByTimeAsync(0)
    expect(client.getState()).toBe('connected')
    socket.throwOnSend = true
    const error = await settle(client.sendRequest('terminal.send', { terminal: 't' }))
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(false)
    client.close()
  })

  it('T-P1: failWhenDisconnected refuses before any frame', async () => {
    const client = connect('ws://desktop.invalid', 'token', 'server-key')
    const error = await settle(
      client.sendRequest('status.get', undefined, { failWhenDisconnected: true })
    )
    expect(error).toMatchObject({ message: 'Not connected: status.get' })
    expect(isRpcNotSent(error)).toBe(true)
    client.close()
  })

  it('T-P4 / T-P6: a closed client and a disconnect reject connect waiters as not-sent', async () => {
    const client = connect('ws://desktop.invalid', 'token', 'server-key')
    const waiting = settle(client.sendRequest('status.get'))
    client.close()
    const closedWait = await waiting
    expect(isRpcNotSent(closedWait)).toBe(true)
    const afterClose = await settle(client.sendRequest('status.get'))
    expect(afterClose).toMatchObject({ message: 'Client closed' })
    expect(isRpcNotSent(afterClose)).toBe(true)
  })

  it('T-P5: a connect wait that times out is not-sent', async () => {
    const client = connect('ws://desktop.invalid', 'token', 'server-key')
    const waiting = settle(client.sendRequest('status.get', undefined, { timeoutMs: 1_000 }))
    await vi.advanceTimersByTimeAsync(1_000)
    const error = await waiting
    expect(error).toMatchObject({
      message: 'Timed out while connecting to the remote Orca runtime.'
    })
    expect(isRpcNotSent(error)).toBe(true)
    client.close()
  })

  it('T-P7: the retry limit refuses before the send', async () => {
    const client = connect('ws://desktop.invalid', 'token', 'server-key')
    for (let attempt = 0; attempt < 40 && client.getReconnectAttempt() < 12; attempt += 1) {
      mockSockets[mockSockets.length - 1]!.drop()
      await vi.advanceTimersByTimeAsync(120_000)
    }
    const error = await settle(client.sendRequest('status.get'))
    expect(error).toMatchObject({ message: 'Connection retry limit reached' })
    expect(isRpcNotSent(error)).toBe(true)
    client.close()
  })

  it('T-P-neg: written requests whose reply is lost stay delivery-unknown and unmarked as not-sent', async () => {
    const { client, socket } = connectAuthenticated()
    const pending = settle(client.sendRequest('terminal.send', { terminal: 't' }))
    await Promise.resolve()
    socket.drop()
    const error = await pending
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    expect(isRpcNotSent(error)).toBe(false)
    client.close()
  })
})

describe('DirectRpcClient stream adapter', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockSockets.length = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This socket fixture supplies the constructor, states, handlers, send and close consumed by the real client.
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.WebSocket = originalWebSocket
  })

  const subscribed = (socket: MockWebSocket | undefined) =>
    (socket?.sent ?? []).some((payload) => payload.includes('"stats.subscribe"'))

  async function authenticate(socket: MockWebSocket, beforeAuthenticated: () => void) {
    socket.open()
    socket.receive(JSON.stringify({ type: 'e2ee_ready' }))
    await vi.advanceTimersByTimeAsync(0)
    beforeAuthenticated()
    socket.receive('encrypted:{"type":"e2ee_authenticated"}')
    await vi.advanceTimersByTimeAsync(0)
  }

  for (const failure of ['attempted', 'not-admitted'] as const) {
    it(`T-D35b: a live subscribe whose frame is ${failure} ends the stream instead of counting it sent`, async () => {
      const { client, socket } = connectAuthenticated()
      await vi.advanceTimersByTimeAsync(0)
      if (failure === 'attempted') {
        socket.throwOnSend = true
      } else {
        socket.readyState = MockWebSocket.CLOSED
      }
      const events: unknown[] = []
      client.subscribe('stats.subscribe', {}, (event) => events.push(event))
      expect(events).toEqual([expect.objectContaining({ type: 'error' })])
      client.close()
    })
  }

  for (const failure of ['attempted', 'not-admitted'] as const) {
    it(`T-D35b: a replay the socket ${failure === 'attempted' ? 'throws on' : 'refuses'} stays unsent and replays on the next connection`, async () => {
      const { client, socket } = connectAuthenticated()
      await vi.advanceTimersByTimeAsync(0)
      socket.drop()
      // Queued while reconnecting: nothing is written yet.
      client.subscribe('stats.subscribe', {}, () => {})
      await vi.advanceTimersByTimeAsync(5_000)
      const second = mockSockets.at(-1)!
      expect(second).not.toBe(socket)
      await authenticate(second, () => {
        if (failure === 'attempted') {
          second.throwOnSend = true
        } else {
          second.readyState = MockWebSocket.CLOSED
        }
      })
      expect(subscribed(second)).toBe(false)
      if (second.readyState !== MockWebSocket.CLOSED) {
        second.drop()
      } else {
        second.onclose?.()
      }
      await vi.advanceTimersByTimeAsync(30_000)
      const third = mockSockets.at(-1)!
      expect(third).not.toBe(second)
      await authenticate(third, () => {})
      expect(subscribed(third)).toBe(true)
      client.close()
    })
  }
})

describe('request tracker FrameSend branches', () => {
  function tracker(sendFrame: () => FrameSend) {
    return new RpcClientRequestTracker({
      nextId: () => 'id-1',
      getState: () => 'connected',
      waitForConnected: async () => {},
      sendFrame
    })
  }

  it('T-D35a: not-admitted is not-sent; attempted is delivery-unknown; neither is truthy-sent', async () => {
    const refused = await settle(tracker(() => 'not-admitted').sendRequest('m'))
    expect(isRpcNotSent(refused)).toBe(true)
    expect(isRpcDeliveryUnknown(refused)).toBe(false)
    const attempted = await settle(tracker(() => 'attempted').sendRequest('m'))
    expect(isRpcDeliveryUnknown(attempted)).toBe(true)
    expect(isRpcNotSent(attempted)).toBe(false)
  })

  it('T-P2: a signalled request that finds the link gone after the wait is not-sent', async () => {
    let state: 'connected' | 'disconnected' = 'disconnected'
    const requests = new RpcClientRequestTracker({
      nextId: () => 'id-1',
      getState: () => state,
      waitForConnected: async () => {},
      sendFrame: () => 'sent'
    })
    const error = await settle(
      requests.sendRequest('m', undefined, { signal: new AbortController().signal })
    )
    expect(error).toMatchObject({ message: 'Not connected: m' })
    expect(isRpcNotSent(error)).toBe(true)
    state = 'connected'
  })

  it('T-P3b: the synchronous refusal settles before a forced close queued during the send', async () => {
    let requests: RpcClientRequestTracker | null = null
    requests = new RpcClientRequestTracker({
      nextId: () => 'id-1',
      getState: () => 'connected',
      waitForConnected: async () => {},
      sendFrame: () => {
        requests?.rejectAll('Connection interrupted', { deliveryUnknown: true })
        return 'not-admitted'
      }
    })
    const error = await settle(requests.sendRequest('m'))
    expect(isRpcNotSent(error)).toBe(true)
    expect(isRpcDeliveryUnknown(error)).toBe(false)
  })
})

describe('connection-state waiters', () => {
  it('T-P6: the shared waiter error on disconnect and auth failure is not-sent', async () => {
    const connection = new RpcClientConnectionState({
      endpoint: 'ws://desktop.invalid',
      getReconnectAttempt: () => 0,
      isClosed: () => false
    })
    const first = settle(connection.waitForConnected())
    connection.publish('connecting')
    connection.publish('disconnected')
    expect(isRpcNotSent(await first)).toBe(true)
    const second = settle(connection.waitForConnected())
    connection.publish('auth-failed')
    expect(isRpcNotSent(await second)).toBe(true)
  })
})
