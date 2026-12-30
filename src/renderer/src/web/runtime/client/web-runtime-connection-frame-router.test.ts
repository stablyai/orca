import { afterEach, expect, it, vi } from 'vitest'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { createPairedE2EEClientHandshake } from '#shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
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

afterEach(() => (vi.unstubAllGlobals(), vi.useRealTimers()))

function setupWebTransport(now: () => number = () => 0) {
  const hostKey = NODE_PAIRED_E2EE_PRIMITIVES.publicKeyToBase64(
    NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey
  )
  const sockets: MockWS[] = []
  class MockWS {
    static OPEN = 1
    static CONNECTING = 0
    readonly OPEN = 1
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((e: { data: unknown }) => void) | null = null
    sent: unknown[] = []
    closed = false
    constructor() {
      sockets.push(this)
    }
    send = (d: unknown) => this.sent.push(d)
    close = () => ((this.closed = true), (this.readyState = 3))
    open = () => ((this.readyState = 1), this.onopen?.())
  }
  const [store, noop] = [new Map<string, string>(), () => {}]
  const ev = { addEventListener: noop, removeEventListener: noop }
  const ls = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v)
  }
  vi.stubGlobal('WebSocket', MockWS)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('document', { visibilityState: 'visible', ...ev })
  vi.stubGlobal('window', { localStorage: ls, setTimeout, clearTimeout, btoa, atob, ...ev })
  const conn = {
    endpoint: 'ws://127.0.0.1:9999',
    hostPublicKeyB64: hostKey,
    credential: { kind: 'token' as const, deviceToken: 'device-token' }
  }
  return {
    hostKey,
    sockets,
    create: (reconnect: boolean, states: string[] = []) =>
      new WebRuntimeConnectionTransport(
        conn,
        { now, isDocumentVisible: () => true },
        { reconnect, onStateChanged: (s) => states.push(s) }
      )
  }
}

it('replaces a superseded legacy web socket once with v2 and caps replacement by the handshake deadline', async () => {
  const ready = JSON.stringify({ type: 'e2ee_ready' })
  const env = setupWebTransport()
  const states: string[] = []
  const tr = env.create(false, states)
  env.sockets[0]!.open()
  webE2EEFramingPolicy(env.hostKey).noteV2Authenticated()
  env.sockets[0]!.onmessage?.({ data: ready })
  await Promise.resolve()
  const [s0, s1] = env.sockets
  const disc = states.includes('disconnected')
  expect([s0!.closed, s0!.sent.length, env.sockets.length, disc]).toEqual([true, 1, 2, false])
  s1!.open()
  expect([JSON.parse(String(s1!.sent[0])).v, tr.state]).toEqual([2, 'handshaking'])
  tr.close()
  vi.useFakeTimers()
  for (const reconnect of [false, true]) {
    let now = 1e3
    const step = async (ms: number) => ((now += ms), await vi.advanceTimersByTimeAsync(ms))
    const run = async (elapsed: number, expected: number) => {
      const c = setupWebTransport(() => now)
      const t = c.create(reconnect)
      c.sockets[0]!.open()
      await step(elapsed)
      webE2EEFramingPolicy(c.hostKey).noteV2Authenticated()
      c.sockets[0]!.onmessage?.({ data: ready })
      await Promise.resolve()
      expect(c.sockets).toHaveLength(expected)
      return { c, t }
    }
    const { c, t } = await run(9_900, 2)
    await step(100)
    expect([c.sockets[1]!.closed, t.state]).toEqual([true, 'disconnected'])
    await step(reconnect ? 1_500 : 30_000)
    expect(c.sockets).toHaveLength(reconnect ? 3 : 2)
    if (reconnect) {
      await step(1e3)
      expect(c.sockets[2]!.closed).toBe(false)
    }
    t.close()
    const exp = await run(10_000, 1)
    expect(exp.t.state).toBe('disconnected')
    exp.t.close()
  }
})
