import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { redialClient } from '../connection/connection-retry-action'
import { recordSocketDeadlineAppState } from '../connection/socket-deadline-clock'
import { createStableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { connect } from './direct-rpc-connect'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'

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

  send(payload: string): void {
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

function readRequest(payload: string): { id: string; method: string } | null {
  const value: unknown = JSON.parse(payload.replace(/^encrypted:/, ''))
  return value &&
    typeof value === 'object' &&
    'id' in value &&
    typeof value.id === 'string' &&
    'method' in value &&
    typeof value.method === 'string'
    ? { id: value.id, method: value.method }
    : null
}

function hasSentRequest(socket: MockWebSocket, method: string): boolean {
  return socket.sent.some((payload) => readRequest(payload)?.method === method)
}

function authenticate(socket: MockWebSocket): void {
  socket.open()
  socket.receive(JSON.stringify({ type: 'e2ee_ready' }))
  socket.receive('encrypted:{"type":"e2ee_authenticated"}')
}

function connectAuthenticated(endpoint = 'ws://desktop.invalid'): {
  client: ReturnType<typeof connect>
  socket: MockWebSocket
} {
  const client = connect(endpoint, 'token', 'server-key')
  const socket = mockSockets[mockSockets.length - 1]!
  authenticate(socket)
  return { client, socket }
}

// Written frames with lost replies must remain delivery-unknown so UI cannot claim a mutation definitely failed.
describe('mobile rpc-client socket recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockSockets.length = 0
    vi.stubGlobal('WebSocket', MockWebSocket)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('accepts the pending authentication reply across repeated background returns', () => {
    const client = connect('ws://desktop.invalid', 'token', 'server-key')
    const socket = mockSockets[0]!
    try {
      socket.open()
      vi.advanceTimersByTime(4_800)
      socket.receive('{"type":"e2ee_ready"}')
      for (let i = 0; i < 2; i++) {
        recordSocketDeadlineAppState('background')
        vi.advanceTimersByTime(2_400)
        recordSocketDeadlineAppState('active')
        client.notifyForeground('app-resume')
      }
      socket.receive('encrypted:{"type":"e2ee_authenticated"}')
      expect(client.getState()).toBe('connected')
    } finally {
      client.close()
      recordSocketDeadlineAppState('active')
    }
  })

  it('keeps a slow connection when both sign-in replies crossed background returns', () => {
    const client = connect('ws://desktop.invalid', 'token', 'server-key')
    const socket = mockSockets[0]!
    const resume = () => {
      recordSocketDeadlineAppState('background')
      vi.advanceTimersByTime(2_000)
      recordSocketDeadlineAppState('active')
      client.notifyForeground('app-resume')
    }
    try {
      socket.open()
      vi.advanceTimersByTime(1_000)
      resume()
      vi.advanceTimersByTime(1_800)
      socket.receive('{"type":"e2ee_ready"}')
      vi.advanceTimersByTime(3_000)
      resume()
      socket.receive('encrypted:{"type":"e2ee_authenticated"}')
      resume()
      const probe = readRequest(socket.sent.at(-1)!)!
      vi.advanceTimersByTime(4_800)
      socket.receive(`encrypted:${JSON.stringify({ id: probe.id, ok: true, result: {} })}`)
      expect(client.getState()).toBe('connected')
    } finally {
      client.close()
      recordSocketDeadlineAppState('active')
    }
  })

  it('keeps a duplicate resume but lets Retry replace the retained sign-in', () => {
    const client = createStableLogicalRpcClient(
      connect('ws://desktop.invalid', 'token', 'server-key'),
      'lan'
    )
    try {
      mockSockets[0]!.open()
      recordSocketDeadlineAppState('background')
      vi.advanceTimersByTime(2_400)
      recordSocketDeadlineAppState('active')
      client.notifyForeground('app-resume')
      client.notifyForeground('app-resume')
      expect(client.getState()).toBe('handshaking')

      redialClient(client)
      expect(client.getState()).toBe('connecting')
      authenticate(mockSockets[1]!)
      expect(client.getState()).toBe('connected')
    } finally {
      client.close()
      recordSocketDeadlineAppState('active')
    }
  })

  it('restores dormant Tailnet retries when a resume dial fails in the background', () => {
    const client = connect('ws://100.100.100.100:7777', 'token', 'server-key')
    try {
      for (let failure = 0; failure < 11; failure++) {
        mockSockets.at(-1)!.drop()
        vi.advanceTimersToNextTimer()
      }
      mockSockets.at(-1)!.drop()

      recordSocketDeadlineAppState('background')
      recordSocketDeadlineAppState('active')
      client.notifyForeground('app-resume')

      recordSocketDeadlineAppState('background')
      mockSockets.at(-1)!.drop()
      vi.advanceTimersByTime(10_000)
      recordSocketDeadlineAppState('active')
      client.notifyForeground('app-resume')

      vi.advanceTimersByTime(5 * 60_000)
      authenticate(mockSockets.at(-1)!)
      expect(client.getState()).toBe('connected')
    } finally {
      client.close()
      recordSocketDeadlineAppState('active')
    }
  })

  it('marks in-flight requests as delivery-unknown when the socket drops', async () => {
    const { client, socket } = connectAuthenticated()
    const requestError = client.sendRequest('terminal.send', { terminal: 't' }).then(
      () => null,
      (error: Error) => error
    )
    await Promise.resolve()
    expect(hasSentRequest(socket, 'terminal.send')).toBe(true)

    socket.drop()

    const error = await requestError
    expect(error).toMatchObject({ message: 'Connection interrupted' })
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    client.close()
  })

  it('marks timed-out requests as delivery-unknown', async () => {
    const { client, socket } = connectAuthenticated()
    // Expire the request before the activity probe so this covers deadline ambiguity independently of socket loss.
    const requestError = client
      .sendRequest('terminal.send', { terminal: 't' }, { timeoutMs: 1_000 })
      .then(
        () => null,
        (error: Error) => error
      )
    await Promise.resolve()
    expect(hasSentRequest(socket, 'terminal.send')).toBe(true)

    await vi.advanceTimersByTimeAsync(1_000)

    const error = await requestError
    expect(error).toMatchObject({ message: 'Request timed out: terminal.send' })
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    client.close()
  })

  it('marks a written request unknown when another request triggers auth recovery', async () => {
    const { client, socket } = connectAuthenticated()
    const sendError = client.sendRequest('terminal.send', { terminal: 't' }).then(
      () => null,
      (error: Error) => error
    )
    const authProbe = client.sendRequest('status.get')
    await Promise.resolve()
    expect(hasSentRequest(socket, 'terminal.send')).toBe(true)
    const probe = socket.sent.map(readRequest).find((request) => request?.method === 'status.get')
    if (!probe) {
      throw new Error('Expected the written status probe')
    }

    socket.receive(
      `encrypted:${JSON.stringify({ id: probe.id, ok: false, error: { code: 'unauthorized', message: 'Unauthorized' } })}`
    )
    await expect(authProbe).resolves.toMatchObject({
      ok: false,
      error: { code: 'unauthorized' }
    })

    const error = await sendError
    expect(isRpcDeliveryUnknown(error)).toBe(true)
    client.close()
  })

  it('does not mark requests whose frame never reached the wire', async () => {
    const { client, socket } = connectAuthenticated()
    // Simulate RN dropping onclose: the socket is dead but state is still 'connected'.
    socket.readyState = MockWebSocket.CLOSED

    const error = await client.sendRequest('terminal.send', { terminal: 't' }).then(
      () => null,
      (caught: Error) => caught
    )
    expect(error).toMatchObject({ message: 'Connection interrupted' })
    expect(isRpcDeliveryUnknown(error)).toBe(false)
    client.close()
  })
})
