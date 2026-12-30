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
  type Cred = WebCred.WebRuntimeCredentialSource
  type Plan = WebCred.WebRuntimeAuthPlan
  const [ready, noop, store] = ['{"type":"e2ee_ready"}', () => {}, new Map<string, string>()]
  const tok: Plan = { kind: 'legacy-token', deviceToken: 'device-token' }
  const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
  const planOf = (x: WebRuntimeConnectionTransport) => Reflect.get(Reflect.get(x, 'auth'), 'plan')
  const ev = { addEventListener: noop, removeEventListener: noop }
  const getItem = (k: string) => store.get(k) ?? null
  const setItem = (k: string, v: string) => void store.set(k, v)
  let [sockets, states, now] = [Array<MockWS>(), Array<string>(), 1e3]
  class MockWS {
    static OPEN = 1
    static CONNECTING = 0
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((e: { data: unknown }) => void) | null = null
    sent: unknown[] = []
    closed = false
    id = sockets.push(this)
    send = (d: unknown) => this.sent.push(d)
    close = () => ((this.closed = true), (this.readyState = 3))
    open = () => ((this.readyState = 1), this.onopen?.())
  }
  const st = (vi.useFakeTimers(), (k: string, v: unknown) => vi.stubGlobal(k, v))
  const win = { localStorage: { getItem, setItem }, setTimeout, clearTimeout, btoa, atob, ...ev }
  void (st('WebSocket', MockWS), st('navigator', { onLine: true }))
  void (st('document', { visibilityState: 'visible', ...ev }), st('window', win))
  const [P, clk] = [NODE_PAIRED_E2EE_PRIMITIVES, { now: () => now, isDocumentVisible: () => true }]
  const step = async (ms: number) => ((now += ms), await vi.advanceTimersByTimeAsync(ms))
  const run = async (rc: boolean, ms: number, n: number, cred?: Cred) => {
    const hk = (([sockets, states] = [[], []]), P.publicKeyToBase64(P.generateKeyPair().publicKey))
    const credential = { kind: 'token' as const, deviceToken: 'device-token' }
    const conn = { endpoint: 'ws://127.0.0.1:9999', hostPublicKeyB64: hk, credential }
    const opt = { reconnect: rc, credential: cred, onStateChanged: (s: string) => states.push(s) }
    const t = new WebRuntimeConnectionTransport(conn, clk, opt)
    const s0 = (await (sockets[0]!.open(), ms ? step(ms) : Promise.resolve()), sockets[0]!)
    await (webE2EEFramingPolicy(hk).noteV2Authenticated(), s0.onmessage?.({ data: ready }))
    return (eq(sockets.length, n), { s: sockets, t })
  }
  const { s: bs, t: bt } = await run(false, 0, 2)
  eq([bs[0]!.closed, bs[0]!.sent.length, states.includes('disconnected')], [true, 1, false])
  eq([(bs[1]!.open(), JSON.parse(String(bs[1]!.sent[0])).v), bt.state], [2, 'handshaking'])
  const [ok, e] = [async () => {}, createWebRuntimeUnauthorizedError('device-revoked')]
  const noMig = { migrated: ok, migrationUnavailable: noop, deviceRevoked: async () => false }
  for (const rc of (bt.close(), [false, true])) {
    const { s, t } = await run(rc, 9_900, 2)
    eq([(await step(100), s[1]!.closed), t.state], [true, 'disconnected'])
    const n1 = (await step(rc ? 1_500 : 30_000), s.length)
    eq([n1, rc && (await step(1e3), s[2]!.closed)], [rc ? 3 : 2, false])
    const exp = (t.close(), await run(rc, 10_000, 1))
    eq([exp.t.state, exp.t.close()], ['disconnected', undefined])
    let [calls, res, rej] = [0, (_p: Plan) => {}, (_e: unknown) => {}]
    const mkP = () => new Promise<Plan>((r, j) => ((res = r), (rej = j)))
    const cred = { ...noMig, nextPlan: () => (++calls === 2 ? mkP() : tok) }
    for (const m of ['timer', 'late-ok', 'late-err'] as const) {
      const { s: ps, t: pt } = ((calls = 0), await run(rc, 9_900, 1, cred))
      const [p0, tm] = [planOf(pt), m === 'timer']
      const go = () => (m === 'late-err' ? rej(e) : res({ ...tok, deviceToken: m }))
      await (tm ? step(100) : ((now += 100), go(), Promise.resolve().then(noop)))
      eq([pt.state, ps.length], ['disconnected', 1])
      await (tm && (rc ? step(1_500) : step(0)).then(() => (go(), step(0))))
      eq([ps.length, planOf(pt), pt.close()], [tm && rc ? 2 : 1, p0, undefined])
    }
  }
})
