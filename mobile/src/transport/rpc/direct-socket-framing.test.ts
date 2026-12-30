import { randomBytes as nodeRandomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopMobileE2EEV2Session } from '../../../../src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-v2-desktop-session'
import {
  deriveSharedKey,
  encrypt,
  encryptBytes
} from '../../../../src/shared/remote-runtime/e2ee/node/e2ee-crypto'

const storage = new Map<string, string>()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(nodeRandomBytes(length)),
  getRandomValues: <T extends Uint8Array>(array: T): T => {
    array.set(nodeRandomBytes(array.byteLength))
    return array
  }
}))

vi.mock('../connection/mobile-runtime-capability-negotiation', () => ({
  negotiateMobileRuntimeCapabilities: (args: { onReady: () => void }) => args.onReady()
}))

import { watchHostRevocation } from '../connection/host-revocation-watch'
import { createStableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import {
  hydrateE2EEV2HostLatch,
  resetE2EEV2HostLatchForTests
} from '../encryption/e2ee-v2-host-latch'
import { connect } from './direct-rpc-connect'
import { createDirectSocketFraming } from './direct-socket-framing'

const desktopKeys = nacl.box.keyPair()
const desktopPublicKeyB64 = Buffer.from(desktopKeys.publicKey).toString('base64')

class MockWebSocket {
  static OPEN = 1
  readonly OPEN = 1
  readyState = 0
  bufferedAmount = 0
  onopen: (() => void) | null = null
  onclose: ((event?: { code?: number; reason?: string; wasClean?: boolean }) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  sent: (string | Uint8Array)[] = []
  close = vi.fn(() => {
    if (this.readyState !== 3) {
      this.readyState = 3
      this.onclose?.()
    }
  })

  constructor(readonly endpoint: string) {
    sockets.push(this)
  }

  send(frame: string | Uint8Array): void {
    this.sent.push(frame)
  }

  open(): void {
    this.readyState = 1
    this.onopen?.()
  }

  receive(data: unknown): void {
    this.onmessage?.({ data })
  }
}

const sockets: MockWebSocket[] = []
const flush = () => vi.advanceTimersByTimeAsync(0)

async function nextSocket(): Promise<MockWebSocket> {
  const count = sockets.length
  for (let elapsed = 0; sockets.length === count && elapsed < 60_000; elapsed += 100) {
    await vi.advanceTimersByTimeAsync(100)
  }
  return sockets.at(-1)!
}

function createHostSession(socket: MockWebSocket, secretKey = desktopKeys.secretKey) {
  const host = DesktopMobileE2EEV2Session.create({
    hello: JSON.parse(String(socket.sent[0])),
    serverSecretKey: secretKey,
    expectedContext: { transport: 'direct' }
  })
  expect(host).not.toBeNull()
  return host!
}

describe('direct E2EE v2 handshake error routing', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    sockets.length = 0
    storage.clear()
    resetE2EEV2HostLatchForTests()
    await hydrateE2EEV2HostLatch()
    vi.stubGlobal('WebSocket', MockWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('reconnects without latching auth-failed or triggering revocation when auth-reply decryption fails', async () => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64)
    const logical = createStableLogicalRpcClient(client, 'lan')
    const revocations: boolean[] = []
    const stopWatch = watchHostRevocation(logical, (revoked) => revocations.push(revoked))

    for (let attempt = 0; attempt < 4; attempt++) {
      const socket = attempt === 0 ? sockets[0]! : await nextSocket()
      socket.open()
      const host = createHostSession(socket)
      socket.receive(JSON.stringify(host.ready))
      await flush()
      expect(socket.sent).toHaveLength(2)

      socket.receive('not-a-valid-encrypted-auth-reply')
      await flush()

      expect(socket.close).toHaveBeenCalled()
      expect(client.getState()).toBe('reconnecting')
      expect(revocations).toEqual([])
    }

    const recoverySocket = await nextSocket()
    recoverySocket.open()
    const host = createHostSession(recoverySocket)
    recoverySocket.receive(JSON.stringify(host.ready))
    await flush()
    recoverySocket.receive(
      host.sealText(
        JSON.stringify({
          type: 'e2ee_authenticated',
          v: 2,
          transcriptHashB64: host.transcriptHashB64
        })
      )
    )
    await flush()

    expect(client.getState()).toBe('connected')
    expect(revocations).toEqual([false])

    stopWatch()
    logical.close()
  })

  it('latches auth-failed and triggers revocation after three explicit encrypted e2ee_error rejections', async () => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64)
    const logical = createStableLogicalRpcClient(client, 'lan')
    const revocations: boolean[] = []
    const stopWatch = watchHostRevocation(logical, (revoked) => revocations.push(revoked))

    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = attempt === 0 ? sockets[0]! : await nextSocket()
      socket.open()
      const host = createHostSession(socket)
      socket.receive(JSON.stringify(host.ready))
      await flush()

      socket.receive(host.sealText(JSON.stringify({ type: 'e2ee_error', message: 'revoked' })))
      await flush()
    }

    expect(client.getState()).toBe('auth-failed')
    expect(revocations).toEqual([true])

    stopWatch()
    logical.close()
  })

  it('still latches auth-failed when a re-keyed host sends a mismatched e2ee_ready', async () => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64)
    const rekeyed = nacl.box.keyPair()

    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = attempt === 0 ? sockets[0]! : await nextSocket()
      socket.open()
      const host = createHostSession(socket, rekeyed.secretKey)
      socket.receive(JSON.stringify(host.ready))
      await flush()
      expect(socket.sent).toHaveLength(1)
    }

    expect(client.getState()).toBe('auth-failed')
    client.close()
  })

  it('preserves binary-before-text FIFO order on legacy sockets when binary decoding is async', async () => {
    const socket = new WebSocket('ws://desktop.invalid')
    const mockSocket = sockets.at(-1)!
    const delivered: string[] = []
    const framing = createDirectSocketFraming({
      framing: 'legacy',
      mayUseLegacy: () => true,
      socket,
      serverPublicKeyB64: desktopPublicKeyB64,
      deviceToken: 'device-token',
      emitLog: () => {},
      events: {
        onReadyAccepted: () => {},
        onAuthenticated: () => {},
        onText: (plaintext) => delivered.push(`text:${plaintext}`),
        onBinary: (plaintext) =>
          delivered.push(`binary:${Buffer.from(plaintext).toString('utf8')}`),
        onAuthRejected: () => {
          throw new Error('unexpected auth rejection')
        },
        onProtocolError: (error) => {
          throw error
        }
      }
    })

    framing.start()
    const parsedHello: unknown = JSON.parse(String(mockSocket.sent[0]))
    const publicKeyB64 =
      typeof parsedHello === 'object' &&
      parsedHello !== null &&
      'publicKeyB64' in parsedHello &&
      typeof parsedHello.publicKeyB64 === 'string'
        ? parsedHello.publicKeyB64
        : ''
    expect(publicKeyB64.length).toBeGreaterThan(0)
    const sharedKey = deriveSharedKey(desktopKeys.secretKey, Buffer.from(publicKeyB64, 'base64'))
    framing.handleInbound(JSON.stringify({ type: 'e2ee_ready' }))
    await flush()
    framing.handleInbound(encrypt(JSON.stringify({ type: 'e2ee_authenticated' }), sharedKey))
    await flush()

    const sealedBinary = encryptBytes(new Uint8Array(Buffer.from('pack-frame')), sharedKey)
    const asyncBinaryPayload = {
      arrayBuffer: async () => {
        await Promise.resolve()
        return sealedBinary.buffer.slice(
          sealedBinary.byteOffset,
          sealedBinary.byteOffset + sealedBinary.byteLength
        )
      }
    }
    const sealedEndText = encrypt('{"type":"end"}', sharedKey)

    framing.handleInbound(asyncBinaryPayload)
    framing.handleInbound(sealedEndText)
    await flush()

    expect(delivered).toEqual(['binary:pack-frame', 'text:{"type":"end"}'])
    framing.dispose()
  })

  it('refuses legacy auth completion when the host latches v2 while e2ee_auth is in flight', async () => {
    const socket = new WebSocket('ws://desktop.invalid')
    const mockSocket = sockets.at(-1)!
    let allowLegacy = true
    let authenticated = false
    const protocolErrors: Error[] = []
    const framing = createDirectSocketFraming({
      framing: 'legacy',
      mayUseLegacy: () => allowLegacy,
      socket,
      serverPublicKeyB64: desktopPublicKeyB64,
      deviceToken: 'device-token',
      emitLog: () => {},
      events: {
        onReadyAccepted: () => {},
        onAuthenticated: () => {
          authenticated = true
        },
        onText: () => {},
        onBinary: () => {},
        onAuthRejected: () => {
          throw new Error('unexpected auth rejection')
        },
        onProtocolError: (error) => {
          protocolErrors.push(error)
        }
      }
    })

    framing.start()
    const parsedHello: unknown = JSON.parse(String(mockSocket.sent[0]))
    const publicKeyB64 =
      typeof parsedHello === 'object' &&
      parsedHello !== null &&
      'publicKeyB64' in parsedHello &&
      typeof parsedHello.publicKeyB64 === 'string'
        ? parsedHello.publicKeyB64
        : ''
    expect(publicKeyB64.length).toBeGreaterThan(0)
    const sharedKey = deriveSharedKey(desktopKeys.secretKey, Buffer.from(publicKeyB64, 'base64'))
    framing.handleInbound(JSON.stringify({ type: 'e2ee_ready' }))
    await flush()
    allowLegacy = false
    framing.handleInbound(encrypt(JSON.stringify({ type: 'e2ee_authenticated' }), sharedKey))
    await flush()

    expect(authenticated).toBe(false)
    expect(protocolErrors).toHaveLength(1)
    expect(protocolErrors[0]?.message).toContain('latched to E2EE v2')
    framing.dispose()
  })
})
