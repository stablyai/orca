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
  let sockets: MockWS[] = []
  class MockWS {
    static OPEN = 1
    static CONNECTING = 0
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
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', MockWS)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('document', { visibilityState: 'visible', ...ev })
  const win = { localStorage: { getItem, setItem }, setTimeout, clearTimeout, btoa, atob, ...ev }
  vi.stubGlobal('window', win)
  let now = 1e3
  let states: string[] = []
  const cred0 = { kind: 'token' as const, deviceToken: 'device-token' }
  const clk = { now: () => now, isDocumentVisible: () => true }
  const step = async (ms: number) => ((now += ms), await vi.advanceTimersByTimeAsync(ms))
  const run = async (rc: boolean, ms: number, n: number, cred?: Cred) => {
    ;[sockets, states] = [[], []]
    const p = NODE_PAIRED_E2EE_PRIMITIVES
    const hk = p.publicKeyToBase64(p.generateKeyPair().publicKey)
    const conn = { endpoint: 'ws://127.0.0.1:9999', hostPublicKeyB64: hk, credential: cred0 }
    const opt = { reconnect: rc, credential: cred, onStateChanged: (s: string) => states.push(s) }
    const t = new WebRuntimeConnectionTransport(conn, clk, opt)
    sockets[0]!.open()
    await (ms ? step(ms) : Promise.resolve())
    webE2EEFramingPolicy(hk).noteV2Authenticated()
    sockets[0]!.onmessage?.({ data: ready })
    await Promise.resolve()
    eq(sockets.length, n)
    return { s: sockets, t }
  }
  const base = await run(false, 0, 2)
  eq([base.s[0]!.closed, base.s[0]!.sent.length, states.includes('disconnected')], [true, 1, false])
  base.s[1]!.open()
  eq([JSON.parse(String(base.s[1]!.sent[0])).v, base.t.state], [2, 'handshaking'])
  base.t.close()
  const ok = async () => {}
  const noMig = { migrated: ok, migrationUnavailable: noop, deviceRevoked: async () => false }
  for (const rc of [false, true]) {
    const { s, t } = await run(rc, 9_900, 2)
    await step(100)
    eq([s[1]!.closed, t.state], [true, 'disconnected'])
    await step(rc ? 1_500 : 30_000)
    eq(s.length, rc ? 3 : 2)
    await (rc ? step(1e3).then(() => eq(s[2]!.closed, false)) : null)
    t.close()
    const exp = await run(rc, 10_000, 1)
    eq([exp.t.state, exp.t.close()], ['disconnected', undefined])
    let [calls, res, rej] = [0, (_p: Plan) => {}, (_e: unknown) => {}]
    const mkP = () => new Promise<Plan>((r, j) => ((res = r), (rej = j)))
    const cred = { ...noMig, nextPlan: () => (++calls === 2 ? mkP() : tok) }
    for (const m of ['timer', 'late-ok', 'late-err'] as const) {
      calls = 0
      const { s: ps, t: pt } = await run(rc, 9_900, 1, cred)
      const p0 = planOf(pt)
      if (m === 'timer') {
        await step(100)
        eq([pt.state, ps.length], ['disconnected', 1])
        await (rc ? step(1_500) : null)
        res({ ...tok, deviceToken: 'stale' })
        await vi.advanceTimersByTimeAsync(0)
        eq([ps.length, planOf(pt)], [rc ? 2 : 1, p0])
      } else {
        now += 100
        const e = createWebRuntimeUnauthorizedError('device-revoked')
        void (m === 'late-err' ? rej(e) : res({ ...tok, deviceToken: 'late' }))
        await Promise.resolve().then(noop)
        eq([pt.state, ps.length, planOf(pt)], ['disconnected', 1, p0])
      }
      pt.close()
    }
  }
})
