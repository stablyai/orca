import { randomBytes as nodeRandomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopMobileE2EEV2Session } from '../../../../src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-v2-desktop-session'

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
import { MobileDirectFallback } from '../connection/mobile-direct-fallback'
import { createStableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { createUndialableDirectClient } from '../connection/undialable-direct-endpoint'
import {
  hydrateE2EEV2HostLatch,
  latchHostToE2EEV2,
  resetE2EEV2HostLatchForTests
} from '../encryption/e2ee-v2-host-latch'
import { connect } from './direct-rpc-connect'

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

async function sendEncryptedRefusal(socket: MockWebSocket): Promise<void> {
  const host = createHostSession(socket)
  socket.receive(JSON.stringify(host.ready))
  await flush()
  socket.receive(host.sealText(JSON.stringify({ type: 'e2ee_error', message: 'revoked' })))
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

  it.each([false, true])('honors encrypted revocation (LAN learned: %s)', async (discoveredLan) => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64, {
      discoveredLan
    })
    const logical = createStableLogicalRpcClient(client, 'lan')
    const revocations: boolean[] = []
    const stopWatch = watchHostRevocation(logical, (revoked) => revocations.push(revoked))

    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = attempt === 0 ? sockets[0]! : await nextSocket()
      socket.open()
      await sendEncryptedRefusal(socket)
      await flush()
    }

    expect(client.getState()).toBe('auth-failed')
    expect(revocations).toEqual([true])

    stopWatch()
    logical.close()
  })

  it.each([
    { bareCloses: 3, revoked: false },
    { bareCloses: 1, revoked: false },
    { bareCloses: 0, revoked: true }
  ])(
    'requires verified refusals to revoke during Relay recovery ($bareCloses bare closes)',
    async ({ bareCloses, revoked }) => {
      latchHostToE2EEV2(desktopPublicKeyB64)
      const logical = createStableLogicalRpcClient(createUndialableDirectClient(), 'relay')
      const states: string[] = []
      const fallback = new MobileDirectFallback(
        logical,
        null,
        () => 'wss://gateway.invalid',
        (endpoint) =>
          connect(endpoint, 'device-token', desktopPublicKeyB64, (state) => states.push(state))
      )
      try {
        const pending = fallback.openBestDirect(new AbortController().signal)
        await flush()
        for (let attempt = 0; attempt < 3; attempt++) {
          const socket = attempt === 0 ? sockets[0]! : await nextSocket()
          socket.open()
          if (attempt < bareCloses) {
            socket.onclose?.({ code: 4001 })
          } else {
            await sendEncryptedRefusal(socket)
          }
          await flush()
        }
        expect(await pending).toBeNull()
        expect(states).toContain('auth-failed')
        expect(logical.isPairingRejected()).toBe(revoked)
      } finally {
        fallback.stop()
        logical.close()
      }
    }
  )

  it('keeps v2 after a bare 4001 before ready on an unverified LAN address', async () => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64, {
      discoveredLan: true
    })
    const socket = sockets[0]!
    socket.open()
    socket.onclose?.({ code: 4001 })
    const retry = await nextSocket()
    expect(retry).not.toBe(socket)
    retry.open()
    expect(JSON.parse(String(retry.sent[0]))).toMatchObject({ type: 'e2ee_hello', v: 2 })
    client.close()
  })

  it('does not revoke a pairing on a bare 4001 after ready from an unverified LAN address', async () => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64, {
      discoveredLan: true
    })
    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = attempt === 0 ? sockets[0]! : await nextSocket()
      socket.open()
      socket.receive(JSON.stringify(createHostSession(socket).ready))
      await flush()
      socket.onclose?.({ code: 4001 })
      await flush()
    }
    expect(client.getState()).toBe('reconnecting')
    client.close()
  })

  it.each([
    { discoveredLan: false, state: 'auth-failed' },
    { discoveredLan: true, state: 'reconnecting' }
  ])('wrong host key: $state when learned=$discoveredLan', async ({ discoveredLan, state }) => {
    const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64, {
      discoveredLan
    })
    const rekeyed = nacl.box.keyPair()

    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = attempt === 0 ? sockets[0]! : await nextSocket()
      socket.open()
      const host = createHostSession(socket, rekeyed.secretKey)
      socket.receive(JSON.stringify(host.ready))
      await flush()
      expect(socket.sent).toHaveLength(1)
    }

    expect(client.getState()).toBe(state)
    client.close()
  })
})
