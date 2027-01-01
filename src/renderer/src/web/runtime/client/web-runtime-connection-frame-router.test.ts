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
import { WebRuntimeConnectionTransport as W } from './web-runtime-connection-transport'
import { createWebRuntimeUnauthorizedError } from './web-runtime-client-error'
import { webE2EEFramingPolicy } from '../security/web-e2ee-v2-host-latch'
import type { WebRuntimeTransportSubscription } from './web-runtime-subscription-contract'
import type * as WebCred from '../security/web-runtime-credential-source'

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
it('replaces superseded legacy web sockets once with v2 and bounds deadline/async plans', async () => {
  const [N, eq] = [() => {}, (a: unknown, b: unknown) => expect(a).toEqual(b)]
  const [F, T, U, e] = [false, true, undefined, createWebRuntimeUnauthorizedError('device-revoked')]
  const [ready, ev] = ['{"type":"e2ee_ready"}', { addEventListener: N, removeEventListener: N }]
  const [d, gP] = [new Map<string, string>(), (x: W) => Reflect.get(Reflect.get(x, 'auth'), 'plan')]
  const [getItem, setItem] = [(k: string) => d.get(k) ?? null, d.set.bind(d)]
  const tok = { kind: 'legacy-token' as const, deviceToken: 'device-token' }
  let [sockets, st, now] = [Array<MockWS>(), Array<string>(), 1e3]
  class MockWS {
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((e: { data: unknown }) => void) | null = null
    sent: unknown[] = []
    closed = (sockets.push(this), F)
    send = (d: unknown) => this.sent.push(d)
    close = () => ((this.closed = T), (this.readyState = 3))
    open = () => ((this.readyState = 1), this.onopen?.())
  }
  const sb = (vi.useFakeTimers(), Object.assign(MockWS, { OPEN: 1, CONNECTING: 0 }), vi.stubGlobal)
  const win = { localStorage: { getItem, setItem }, setTimeout, clearTimeout, btoa, atob, ...ev }
  void (sb('WebSocket', MockWS), sb('navigator', { onLine: T }))
  void (sb('document', { visibilityState: 'visible', ...ev }), sb('window', win))
  const [P, clk] = [NODE_PAIRED_E2EE_PRIMITIVES, { now: () => now, isDocumentVisible: () => T }]
  const step = async (ms: number) => ((now += ms), await vi.advanceTimersByTimeAsync(ms))
  const r = async (rc: boolean, m: number, n: number, c?: WebCred.WebRuntimeCredentialSource) => {
    const hk = (([sockets, st] = [[], []]), P.publicKeyToBase64(P.generateKeyPair().publicKey))
    const credential = { kind: 'token' as const, deviceToken: 'device-token' }
    const conn = { endpoint: 'ws://127.0.0.1:9999', hostPublicKeyB64: hk, credential }
    const t = new W(conn, clk, { reconnect: rc, credential: c, onStateChanged: (s) => st.push(s) })
    const s0 = (await (sockets[0]!.open(), m && step(m)), sockets[0]!)
    await (webE2EEFramingPolicy(hk).noteV2Authenticated(), s0.onmessage?.({ data: ready }))
    return (eq(sockets.length, n), { s: sockets, t })
  }
  const { s: bs, t: bt } = await r(F, 0, 2)
  eq([bs[0]!.closed, bs[0]!.sent.length, st.includes('disconnected')], [T, 1, F])
  eq([(bs[1]!.open(), JSON.parse(String(bs[1]!.sent[0])).v), bt.state], [2, 'handshaking'])
  const nm = { migrated: async () => {}, migrationUnavailable: N, deviceRevoked: async () => F }
  for (const rc of (bt.close(), [F, T])) {
    const { s, t } = await r(rc, 9_900, 2)
    eq([(await step(100), s[1]!.closed), t.state], [T, 'disconnected'])
    const n1 = (await step(rc ? 1_500 : 30_000), s.length)
    eq([n1, rc && (await step(1e3), s[2]!.closed), t.close()], [rc ? 3 : 2, F, U])
    await r(rc, 10_000, 1).then((x) => eq([x.t.state, x.t.close()], ['disconnected', U]))
    let [c, p] = [0, Promise.withResolvers<WebCred.WebRuntimeAuthPlan>()]
    const cred = { ...nm, nextPlan: () => (++c === 2 ? p.promise : tok) }
    for (const m of ['timer', 'late-ok', 'late-err'] as const) {
      const { s: ps, t: pt } = await ((c = 0), (p = Promise.withResolvers()), r(rc, 9_900, 1, cred))
      const [p0, tm] = [gP(pt), m === 'timer']
      const go = () => (m === 'late-err' ? p.reject(e) : p.resolve({ ...tok, deviceToken: m }))
      await (tm ? step(100) : ((now += 100), go(), Promise.resolve().then(N)))
      eq([pt.state, ps.length], ['disconnected', 1])
      await (tm && (rc ? step(1_500) : step(0)).then(() => (go(), step(0))))
      eq([ps.length, gP(pt), pt.close()], [tm && rc ? 2 : 1, p0, U])
    }
  }
})
