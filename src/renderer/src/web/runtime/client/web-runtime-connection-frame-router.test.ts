import { afterEach, expect, it, vi } from 'vitest'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { createPairedE2EEClientHandshake } from '#shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake,
  type MobileE2EEV2Ready
} from '#shared/remote-runtime/e2ee/mobile-e2ee-v2-contract'
import { isRecord } from '#shared/validation/record'
import { sealMobileE2EEV2Frame } from '#shared/remote-runtime/e2ee/mobile-e2ee-v2-framing'
import { derivePairedE2EEV2KeySchedule } from '#shared/remote-runtime/e2ee/paired-e2ee-v2-key-schedule'
import type { RpcSuccess } from '#shared/remote-runtime/rpc/rpc-response-shape'
import {
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'
import { routeWebRuntimeConnectionFrame } from './web-runtime-connection-frame-router'
import { WebRuntimeConnectionTransport } from './web-runtime-connection-transport'
import { webE2EEFramingPolicy } from '../security/web-e2ee-v2-host-latch'
import type { WebRuntimeTransportSubscription } from './web-runtime-subscription-contract'

it('delivers surviving terminal output after another terminal ends on the same subscription', async () => {
  const primitives = NODE_PAIRED_E2EE_PRIMITIVES
  const hostKey = primitives.generateKeyPair()
  const handshake = createPairedE2EEClientHandshake({
    primitives,
    hostPublicKeyB64: primitives.publicKeyToBase64(hostKey.publicKey),
    framing: 'legacy'
  })
  const delivered: unknown[] = []
  const subscription: WebRuntimeTransportSubscription = {
    id: 'multiplex',
    method: 'terminal.multiplex',
    params: {},
    callbacks: {
      onResponse: (response) => delivered.push(response),
      onClose: () => delivered.push('closed'),
      onBinary: (bytes) => delivered.push(decodeTerminalStreamFrame(bytes))
    },
    needsReplay: false,
    awaitingFirstResponse: false
  }
  const context: Parameters<typeof routeWebRuntimeConnectionFrame>[2] = {
    getState: () => 'connected',
    getHandshake: () => handshake,
    getSocket: () => null,
    pending: new Map(),
    subscriptions: new Map([[subscription.id, subscription]]),
    sendAuth: () => {},
    setConnected: () => {},
    authRejected: () => {}
  }
  const end = {
    id: subscription.id,
    ok: true,
    streaming: true,
    result: { type: 'end', streamId: 2, verdict: 'exited' },
    _meta: { runtimeId: 'server' }
  } satisfies RpcSuccess

  await routeWebRuntimeConnectionFrame(
    handshake.channel.sealText(JSON.stringify(end)),
    undefined,
    context
  )
  await routeWebRuntimeConnectionFrame(
    handshake.channel.sealBinary(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Output,
        streamId: 1,
        seq: 1,
        payload: Uint8Array.of(65)
      })
    ),
    undefined,
    context
  )

  expect(delivered).toEqual([
    end,
    {
      opcode: TerminalStreamOpcode.Output,
      streamId: 1,
      seq: 1,
      payload: Uint8Array.of(65)
    }
  ])
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('replaces a superseded legacy web socket once with v2 even when reconnect is false', async () => {
  const primitives = NODE_PAIRED_E2EE_PRIMITIVES
  const hostKey = primitives.generateKeyPair()
  const hostPublicKeyB64 = primitives.publicKeyToBase64(hostKey.publicKey)
  const sockets: MockWebSocket[] = []
  class MockWebSocket {
    static OPEN = 1
    readonly OPEN = 1
    readyState = 0
    binaryType = 'blob'
    onopen: (() => void) | null = null
    onmessage: ((event: { data: unknown }) => void) | null = null
    onclose: ((event?: { code?: number }) => void) | null = null
    onerror: (() => void) | null = null
    sent: unknown[] = []
    closed = false
    constructor(readonly url: string) {
      sockets.push(this)
    }
    send(data: unknown): void {
      this.sent.push(data)
    }
    close(): void {
      this.closed = true
      this.readyState = 3
    }
    open(): void {
      this.readyState = 1
      this.onopen?.()
    }
  }
  const storage = new Map<string, string>()
  vi.stubGlobal('WebSocket', MockWebSocket)
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v)
    },
    setTimeout,
    clearTimeout,
    btoa,
    atob,
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {}
  })

  const states: string[] = []
  const transport = new WebRuntimeConnectionTransport(
    {
      endpoint: 'ws://127.0.0.1:9999',
      hostPublicKeyB64,
      credential: { kind: 'token', deviceToken: 'device-token' }
    },
    { now: () => 0, isDocumentVisible: () => true },
    { reconnect: false, onStateChanged: (state) => states.push(state) }
  )
  const wait = transport.waitForConnected(5_000)

  // First socket opens on legacy before another tab/socket latches v2.
  const first = sockets[0]!
  first.open()
  expect(first.sent).toHaveLength(1)
  webE2EEFramingPolicy(hostPublicKeyB64).noteV2Authenticated()

  // Legacy e2ee_ready is refused and transparently replaced with a v2 socket without disconnecting.
  first.onmessage?.({ data: JSON.stringify({ type: 'e2ee_ready' }) })
  await Promise.resolve()
  expect(first.closed).toBe(true)
  expect(first.sent).toHaveLength(1)
  expect(states).not.toContain('disconnected')
  expect(sockets).toHaveLength(2)

  // Second socket completes v2 handshake and resolves waitForConnected.
  const second = sockets[1]!
  second.open()
  const rawHello: unknown = JSON.parse(String(second.sent[0]))
  const clientNonceB64 =
    isRecord(rawHello) && typeof rawHello.clientNonceB64 === 'string' ? rawHello.clientNonceB64 : ''
  const desktopNonce = primitives.randomBytes(32)
  const ready: MobileE2EEV2Ready = {
    type: 'e2ee_ready',
    v: 2,
    desktopPublicKeyB64: hostPublicKeyB64,
    clientNonceB64,
    desktopNonceB64: primitives.encodeBase64(desktopNonce),
    selection: { framing: 2, payloadKinds: ['text', 'binary'] },
    context: {
      protocol: 'orca-mobile-e2ee',
      initiator: 'mobile',
      responder: 'desktop',
      transport: 'direct'
    }
  }
  const handshake = validateMobileE2EEV2Handshake(rawHello, ready)!
  const keys = derivePairedE2EEV2KeySchedule({
    sharedSecret: primitives.deriveSharedKey(hostKey.secretKey, handshake.clientPublicKey),
    transcript: encodeMobileE2EEV2Transcript(handshake),
    clientNonce: handshake.clientNonce,
    desktopNonce: handshake.desktopNonce
  })
  const sealedAuthReply = primitives.encodeBase64(
    sealMobileE2EEV2Frame({
      payload: new TextEncoder().encode(
        JSON.stringify({
          type: 'e2ee_authenticated',
          v: 2,
          transcriptHashB64: primitives.encodeBase64(keys.transcriptHash)
        })
      ),
      key: keys.desktopToMobileKey,
      sessionId: keys.sessionId,
      direction: 'desktop-to-mobile',
      payloadKind: 'text',
      counter: 0n
    })
  )
  second.onmessage?.({ data: JSON.stringify(ready) })
  await Promise.resolve()
  await Promise.resolve()
  second.onmessage?.({ data: sealedAuthReply })
  await expect(wait).resolves.toBeUndefined()
  transport.close()
})
