import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { createServer } from 'node:http'
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E2EEChannel } from './e2ee-channel'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { sendRemoteRuntimeRequestOnOwnSocket as ownReq } from '#shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { RemoteRuntimeSharedControlConnection as SharedConn } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { directRuntimeChannelOpener as openDirect } from '#shared/remote-runtime/control/remote-runtime-direct-authenticated-channel'
import { RemoteRuntimeRequestConnection as ReqConn } from '#shared/remote-runtime/requests/remote-runtime-request-connection'
import { RemoteRuntimeRequestResponseRouter as ReqRouter } from '#shared/remote-runtime/requests/remote-runtime-request-response-router'
import { RemoteRuntimeSubscriptionFrameRouter as SubRouter } from '#shared/remote-runtime/requests/remote-runtime-subscription-frame-router'
import * as rw from '#shared/remote-runtime/requests/remote-runtime-request-ready-waiters'
import { openRemoteRuntimePassthroughSocket as openPt } from '#shared/remote-runtime/remote-runtime-passthrough-socket'
import * as framing from '../../../../../shared/remote-runtime/remote-runtime-client-framing'
import * as reqPrep from '#shared/remote-runtime/requests/remote-runtime-request-preparation'
import { remoteRuntimeReadyError } from '#shared/remote-runtime/requests/remote-runtime-request-frames'
import * as ae from '#shared/app-lifecycle/app-environment'
import * as fr from '#shared/file-content/node-bounded-file-reader'
import { activateBackendRuntime as actRt } from '../../../../backend/core-runtime-activation'
import { BackendCoreProfileShutdown as Shutdown } from '../../../../backend/core-profile-shutdown'
import * as lm from '#shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type * as AuthValidation from './mobile-e2ee-auth-validation'
import {
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/pairing/device-key-capability'

vi.mock('../../../../backend/core-daemon-startup', () => ({
  prepareBackendDaemon: async () => ({ ready: Promise.resolve() })
}))
// Hosts released between v2 and capability-carrying v2 token auth refused the extra field.
const TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES = 'device-token-v2-exact'
vi.mock('./mobile-e2ee-auth-validation', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthValidation>()
  return {
    ...actual,
    authenticateMobileE2EE: (args: Parameters<typeof actual.authenticateMobileE2EE>[0]) => {
      const auth = JSON.parse(args.plaintext)
      return args.v2Session &&
        auth.deviceToken === TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES &&
        auth.clientCapabilities !== undefined
        ? ({ ok: false, code: 'bad_auth' } as const)
        : actual.authenticateMobileE2EE(args)
    }
  }
})

type HostKind = 'current' | 'v2-without-aes-gcm' | 'v2-without-token-capabilities' | 'pre-v2'
type TestHost = {
  connection: PairedRuntimeConnection
  authFramings: ('legacy' | 'v2')[]
  capabilities: unknown[]
  requests: string[]
  stats: () => readonly [number, number, number]
  rejectedCiphersHellos: () => number
  close: () => Promise<void>
}
type Hooks = {
  holdUpgrade?: (c: number) => unknown
  beforeReply?: (c: number, out: number) => unknown
  onHello?: (a: { connIndex: number; hello: Record<string, unknown>; ws: WebSocket }) => unknown
  onClose?: (c: number) => void
}
const [T, F, U, N, sp, wF] = [true, false, undefined, () => {}, vi.spyOn, vi.waitFor]
const br = (d = Promise.withResolvers<void>()) => [d.promise, d.resolve] as const
const [eq, seq] = [(a: unknown, b: unknown) => expect(a).toEqual(b), (...a: unknown[]) => void a]
const { configureRemoteRuntimeE2EEV2HostLatch, remoteRuntimeE2EEV2HostLatchStore: ls } = lm
const [mkHs, v2] = [framing.createRemoteRuntimeClientHandshake, 'status.ping over v2']
const [createRemoteRuntimeClientHandshake, rdy] = [mkHs, '{"type":"e2ee_ready"}']
const latch = (h: TestHost) => ls().latch(h.connection.hostPublicKeyB64)
const fail = (p: unknown, re?: string | RegExp) => expect(p).rejects.toThrow(re)
const [subCb, cln] = [{ onResponse: N, onError: N }, Array<() => unknown>()]
const sub = (h: TestHost, cb: typeof subCb & { onClose?: () => void } = subCb, ms = 5e3) =>
  subscribeRemoteRuntimeTransport(h.connection, 'test.subscribe', U, ms, cb)
const own = (h: TestHost, ms = 5e3) => ownReq(h.connection, 'status.ping', U, ms)

const openHosts: TestHost[] = []
let userDataPath = ''

async function startHost(kind: HostKind, keyPair = nacl.box.keyPair(), hooks?: Hooks) {
  const publicKeyB64 = Buffer.from(keyPair.publicKey).toString('base64')
  const token =
    kind === 'v2-without-token-capabilities'
      ? TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES
      : 'device-token'
  const authFramings: TestHost['authFramings'] = []
  const capabilities: unknown[] = []
  const requests: string[] = []
  let rejectedCiphersHellos = 0
  let [conn1Messages, connectionCount] = [0, 0]
  const hostCapabilities =
    kind === 'current'
      ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY, E2EE_V2_AES256GCM_RUNTIME_CAPABILITY]
      : kind === 'v2-without-aes-gcm'
        ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
        : []
  const [httpServer, server] = [createServer(), new WebSocketServer({ noServer: true })]
  httpServer.on('upgrade', (r, s, h, i = ++connectionCount) => {
    const up = () => server.handleUpgrade(r, s, h, (w) => server.emit('connection', w, r, i))
    void Promise.resolve(hooks?.holdUpgrade?.(i)).then(() => !s.destroyed && up())
  })
  server.on('connection', (ws: WebSocket, _req: unknown, connIndex: number) => {
    let [out, q, s, br] = [0, Promise.resolve(), ws.send.bind(ws), hooks?.beforeReply]
    const sd = (a: unknown[]) => () => void (ws.readyState === 1 && Reflect.apply(s, ws, a))
    const wS = (...a: unknown[]) => (q = q.then(() => br!(connIndex, out++)).then(sd(a)))
    void (br && Reflect.set(ws, 'send', wS))
    let sawHello = false
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === token
          ? {
              deviceId: 'device-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fingerprint',
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onReady: (ready) => {
        authFramings.push(ready.transcriptHashB64 ? 'v2' : 'legacy')
        capabilities.push(ready.capabilitySource.current)
      },
      onError: (code, reason) => ws.close(code, reason)
    })
    channel.onMessage((plaintext, reply) => {
      const { id, method } = JSON.parse(plaintext)
      requests.push(`${method} over ${channel.transcriptHashB64 ? 'v2' : 'legacy'}`)
      const result =
        method === 'status.get' ? { runtimeId: 'r', capabilities: hostCapabilities } : 'pong'
      reply(JSON.stringify({ id, ok: true, result, _meta: { runtimeId: 'r' } }))
    })
    ws.on('close', () => (server.clients.delete(ws), hooks?.onClose?.(connIndex)))
    ws.on('message', (data: Buffer) => {
      const text = data.toString()
      conn1Messages += connIndex === 1 ? 1 : 0
      if (!sawHello) {
        sawHello = true
        const hello = JSON.parse(text)
        if (hooks?.onHello?.({ connIndex, hello, ws })) {
          return
        }
        // A host from before v2 rejects a hello without a legacy public key; a pre-AES-GCM v2 host rejects `ciphers`.
        if (kind === 'pre-v2' && !hello.publicKeyB64) {
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
        if (kind === 'v2-without-aes-gcm' && hello.capabilities?.ciphers !== undefined) {
          rejectedCiphersHellos += 1
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
      }
      channel.handleRawMessage(text)
    })
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const address = httpServer.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const host: TestHost = {
    connection: {
      endpoint: `ws://127.0.0.1:${port}`,
      hostPublicKeyB64: publicKeyB64,
      credential: { kind: 'token', deviceToken: token }
    },
    authFramings,
    capabilities,
    requests,
    stats: () => [conn1Messages, connectionCount, server.clients.size] as const,
    rejectedCiphersHellos: () => rejectedCiphersHellos,
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) {
          client.terminate()
        }
        server.close(() => httpServer.close(() => resolve()))
      })
  }
  openHosts.push(host)
  return host
}

function staged(s: 'hello' | 'ready' | 'auth-reply', ex?: Hooks, [p, P] = br(), [r, R] = br()) {
  const fn = (c: number, o = 0) => (c === 1 && o === +(s < 'h') ? (P(), r) : 0)
  const h: Hooks = { ...ex, [s === 'hello' ? 'holdUpgrade' : 'beforeReply']: fn }
  return startHost('current', U, h).then((host) => ({ host, paused: p, release: R }))
}
function ping(host: TestHost): Promise<unknown> {
  return sendRemoteRuntimeRequestOnSocket(
    host.connection,
    'status.ping',
    undefined,
    5_000,
    undefined,
    undefined,
    undefined,
    ['test.capability.v1'],
    undefined,
    undefined
  ).then((response) => (response.ok ? response.result : response.error))
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-e2ee-v2-latch-'))
  configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
})

afterEach(async () => {
  await (vi.restoreAllMocks(), vi.useRealTimers(), Promise.all(cln.splice(0).map((f) => f())))
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  await ls().flush(true)
  configureRemoteRuntimeE2EEV2HostLatch(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('remote runtime client E2EE framing', () => {
  it('falls back to legacy for a host from before v2 without failing the request', async () => {
    const host = await startHost('pre-v2')

    await expect(ping(host)).resolves.toBe('pong')
    await expect(ping(host)).resolves.toBe('pong')

    expect(host.authFramings).toEqual(['legacy', 'legacy'])
    expect(host.capabilities[0]).toContain('test.capability.v1')
    expect(createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64).framing).toBe(
      'legacy'
    )
  })

  it('retries the first dedicated subscription with XSalsa20 when a rolled-back v2 host rejects cached AES-GCM', async () => {
    const keyPair = nacl.box.keyPair()
    const current = await startHost('current', keyPair)
    const preflight = await sendRemoteRuntimeRequestOnSocket(
      current.connection,
      'status.ping',
      undefined,
      5_000,
      undefined,
      () => {}
    )
    expect(preflight.ok).toBe(true)
    await current.close()

    const rolledBack = await startHost('v2-without-aes-gcm', keyPair)
    const subscription = await subscribeRemoteRuntimeTransport(
      rolledBack.connection,
      'test.subscribe',
      undefined,
      5_000,
      {
        onResponse: () => {},
        onError: () => {}
      }
    )
    subscription.close()

    expect(rolledBack.rejectedCiphersHellos()).toBe(1)
    expect(rolledBack.authFramings).toEqual(['v2'])
  })
  it('probes v2, blocks downgrades, replaces direct channel, isolates abort/timeout', async () => {
    const [A, E] = [() => new AbortController(), (s: string) => new Error(s)]
    for (const k of ['current', 'pre-v2', 'v2-without-token-capabilities'] as const) {
      const [h, [dP, dR]] = [await startHost(k), br()]
      const s = await sub(h, { onResponse: dR, onError: N })
      seq(await dP, eq(h.authFramings, [k < 'p' ? 'v2' : 'legacy']), s.close())
    }
    const [kp, err] = [nacl.box.keyPair(), remoteRuntimeReadyError('downgrade_refused')!]
    const cur = (k?: nacl.BoxKeyPair, h?: Hooks) => startHost('current', k, h)
    const down = await cur(kp, { onHello: ({ ws }) => (ws.send(rdy), 1) })
    const ref = await cur(kp, { onHello: (a) => !a.hello.publicKeyB64 && (a.ws.close(4001), 1) })
    seq(latch(down), await fail(ping(down)), await fail(ping(ref), /E2EE v2/), await fail(sub(ref)))
    eq([down.stats()[1], down.requests, ref.requests], [1, [], ['status.get over legacy']])
    const [z, h] = [sp(ls(), 'isLatched').mockReturnValue(null), mkHs(`${'A'.repeat(43)}=`)]
    const c = mkHs(ref.connection.hostPublicKeyB64, { latchedHostCheck: T })
    seq(expect(() => h.helloText()).toThrow(/latched to E2EE v2/), eq(c.v2Refusal(err), null))
    eq([h.acceptReadyText(rdy), h.v2Refusal(err)], (z.mockRestore(), ['downgrade_refused', null]))
    let [o, k, cld, t, dh, [dP, dR], [aP, aR0]] = [0, 0, 0, 1e3, await cur(), br(), br()]
    const d0 = { onText: N, onBinary: N, onAnswer: N, onAuthenticated: dR }
    const d1 = { ...d0, onTransportOpen: () => ++o, onAuthenticating: () => latch(dh) }
    const r = openDirect(dh.connection, { clientCapabilities: [] })({ ...d1, onClosed: () => ++k })
    eq([await dP, r.ok, o, k, dh.stats()[0], dh.authFramings], [U, T, 1, 0, 1, ['v2']])
    const [ab, ac1] = [await staged('ready', { onClose: () => ++cld >= 2 && aR0() }), A()]
    const [c1, [p2, r2, ac2]] = [new ReqConn(ab.host.connection), [br(), br(), A()]]
    const [r1] = [c1.request('status.ping', U, 5e3, ac1.signal), await ab.paused]
    seq(r.ok && r.channel.close(), ac1.abort(E('all cancelled')), await fail(r1, 'all cancelled'))
    eq([await ping(ab.host), (ab.release(), await aP)], ['pong', U])
    const m = await staged('ready', { holdUpgrade: (c) => c === 2 && (p2[1](), r2[0]) })
    const [c2, wFn] = [new ReqConn(m.host.connection), rw.waitForRemoteRuntimeRequestReady]
    const rq = (ms = 5e3, s?: AbortSignal) => c2.request('status.ping', U, ms, s)
    const [sR, lR, aR] = [rq(80), rq(), rq(5e3, ac2.signal)]
    seq(eq([ab.host.stats()[2], ab.host.stats()[1], c1.close()], [0, 2, U]), await m.paused)
    seq(ac2.abort(E('cancelled')), await fail(aR, 'cancelled'), latch(m.host), m.release())
    seq(await p2[0], await fail(sR, /Timed out/), r2[1]())
    eq([(await lR).ok, m.host.requests, c2.close()], [T, [v2], U])
    for (const n of [10, 100]) {
      const [ws, cs] = [new Set<rw.RemoteRuntimeRequestReadyWaiter>(), [...Array(n)].map(A)]
      const [del, exp, surv] = [sp(ws, 'delete'), cs.map((c) => wFn(ws, c.signal)), wFn(ws)]
      ;(n === 100 ? cs.toReversed() : cs).forEach((c) => c.abort(E('e')))
      seq(await Promise.allSettled(exp), eq([del.mock.calls.length, ws.size], [n, 1]))
      seq(rw.resolveRemoteRuntimeRequestReadyWaiters(ws), eq([await surv, ws.size], [U, 0]))
    }
    for (const mode of ['own', 'sub'] as const) {
      const [[p0, P0], [r0, R0], ev, f] = [br(), br(), Array<unknown>(), () => void ev.push(1)]
      const h = await startHost('current', U, {
        onHello: (a) => a.connIndex === 1 && !a.hello.publicKeyB64 && (a.ws.close(4001), 1),
        beforeReply: (c, o) => (c === 2 && o === 0 ? (P0(), r0) : 0)
      })
      const p = mode === 'own' ? own(h) : sub(h, { onResponse: N, onError: f, onClose: f })
      const res = (await p0, latch(h), R0(), await p)
      seq('close' in res && res.close(), eq([ev, h.authFramings], [[], ['v2']]))
    }
    let [pN, wN] = (sp(performance, 'now').mockImplementation(() => t), [0, 0])
    const expH = (dt: number): Hooks => ({ onHello: ({ ws }) => ((t += dt), ws.close(4001), 1) })
    const tOut = (p: unknown) =>
      expect(p).rejects.toMatchObject({ code: 'runtime_timeout', data: { requestSent: F } })
    const [hP, hV] = [await startHost('pre-v2', U, expH(60)), await cur(U, expH(60))]
    seq(latch(hP), await tOut(own(hP, 50)), await tOut(sub(hV, U, 50)))
    const [hsSpy, pt] = [sp(framing, 'createRemoteRuntimeClientHandshake'), await staged('ready')]
    hsSpy.mockImplementation((k, o) => ((t += hsSpy.mock.calls.length === 2 ? 60 : 0), mkHs(k, o)))
    const ptP = openPt(pt.host.connection, [], { ...d0, onClose: N }, { timeoutMs: 50 })
    seq(await pt.paused, latch(pt.host), pt.release(), await tOut(ptP))
    const ownH = (hsSpy.mockRestore(), await cur(U, expH(49.6)).then((x) => (latch(x), x)))
    const [oP, inc] = [reqPrep.prepareRuntimeSocketRequest, () => (t += ++pN === 2 ? 0.5 : 0)]
    sp(reqPrep, 'prepareRuntimeSocketRequest').mockImplementation((...a) => (inc(), oP(...a)))
    eq((await tOut(own(ownH, 50)), [hP, hV, pt.host, ownH].map((x) => x.stats()[1])), [1, 1, 1, 1])
    const [W, fsp, lsS, addC] = [writeFileSync, fs.promises, fs.readdirSync, cln.push.bind(cln)]
    const [jp, al] = [(x: string) => join(userDataPath, x), Promise.all.bind(Promise)]
    const [file, oU, oO] = [jp(lm.REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME), fsp.unlink, fsp.open]
    type Br = ReturnType<typeof br>
    const [dir, bs] = [file.slice(0, -5), (n: number) => [...Array(n)].map(() => br())]
    const [oR, tk] = [fsp.readdir, () => new Promise((r) => setImmediate(r))]
    const rst = () => (vi.restoreAllMocks(), sp(console, 'warn').mockImplementation(onW))
    const fkT = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    type S = lm.NodeE2EEV2HostLatchStore
    const mO = (fn: typeof oO) => sp(fsp, 'open').mockImplementationOnce(fn)
    const mU = (fn: typeof oU) => sp(fsp, 'unlink').mockImplementation(fn)
    const mk = (p = file, s = lm.createNodeE2EEV2HostLatchStore(p)) => (addC(() => s.flush(T)), s)
    const [has, onW] = [(k: string, p = file) => mk(p).isLatched(k), () => void ++wN]
    const fN = (d: string, x = '.v2') => lsS(d).filter((n) => n.endsWith(x)).length
    const op = (s: S, k: string, m = 0) => (m === 1 ? s.unlatch(k) : s.latch(k), s.flush(m > 1))
    const [cD, cf, eC] = [jp('c'), jp('c.json'), (c: string) => Object.assign(E(c), { code: c })]
    const die = (e: unknown): never => {
      throw e
    }
    const [ac, cl, np] = (vi.restoreAllMocks(), [A(), Array<Promise<unknown>>(), process.execPath])
    const run = (p: string, m: number, o = { timeout: 15e3, signal: ac.signal }) =>
      new Promise<void>((rs, rj) => {
        const s0 = `import { configureRemoteRuntimeE2EEV2HostLatch as c, remoteRuntimeE2EEV2HostLatchStore as g } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts')).href)};c(${JSON.stringify(userDataPath)});const s=g();for(let i=0;i<15;i++)s.latch(${JSON.stringify(p)}+i);if(${m}){await new Promise((r)=>setTimeout(r,${m}));s.latch(${JSON.stringify(p)}+'paused')}await s.flush()`
        const ch = execFile(np, ['--import', 'tsx', '-e', s0], o, (e) => (e ? rj(e) : rs()))
        cl.push(new Promise((r) => ch.once('close', r)))
      })
    await al([run('a-', 50), run('b-', 0)]).finally(() => (ac.abort(), Promise.allSettled(cl)))
    const f0 = (rst(), mk())
    const ok2 = [...Array(15).keys()].every((i) => f0.isLatched(`a-${i}`) && f0.isLatched(`b-${i}`))
    const cor = (eq([ok2, f0.isLatched('a-paused')], [T, T]), W(file, '{bad-json'), mk())
    const leg = (await cor.hydrate(), W(file, '{"version":1,"hosts":["lC"]}'), mk())
    const [rd, st] = (await leg.hydrate(), [sp(fs, 'readdirSync'), sp(fs, 'statSync')])
    const [lr, wt] = [sp(fr, 'readNodeFileSyncWithinLimit'), sp(Atomics, 'wait')]
    const cn = (s: { mock: { calls: unknown[] } }) => s.mock.calls.length
    const decN = (c: unknown[][]) => c.filter((a) => Array.isArray(a[0])).length
    const clr = () => [rd, lr, st].forEach((s) => s.mockClear())
    const hy = async (k = 'p') => (clr(), await leg.hydrate(), [cn(rd), cn(lr), leg.isLatched(k)])
    const w = (eq((await hy()).slice(0, 2), [0, 0]), mk())
    seq(await op(w, 'p'), eq(await hy(), [1, 0, T]), await op(w, 'p', 1), eq(await hy(), [1, 0, F]))
    seq(eq((W(file, '{"hosts":["lC","lD"]}'), await hy('lD')), [0, 1, T]), clr(), leg.latch('m'))
    eq([(leg.unlatch('m'), [st, rd, lr, wt].map(cn)), await leg.flush()], [[0, 0, 0, 0], U])
    eq([(rst(), await op(leg, 'lC', 1), has('lC')), (await op(mk(), 'lC'), has('lC'))], [F, T])
    eq([JSON.parse(readFileSync(file, 'utf8')).hosts, fN(dir, '.off')], [['lC', 'lD'], 0])
    eq([(W(join(dir, 'me.v2'), ''), has('a')), (await op(mk(), 'a', 1), has('a'))], [T, F])
    seq(await op(w, 'st'), await op(leg, 'st', 1), W(file, '{"hosts":["lC","lD","lL"]}'))
    const [lf, lj] = (await op(leg, 'lL', 1), [jp('le.json'), '{"version":1,"hosts":["a","b"]}'])
    const [sK, sC] = (eq([has('st'), has('lL')], [F, F]), W(lf, lj), [mk(lf), mk(lf)])
    seq(await sK.hydrate(), W(lf, '{bad'), await sK.hydrate(), await op(sK, 'a', 1))
    seq(await op(sC, 'b', 1), W(lf, lj), eq([has('a', lf), sC.isLatched('b')], [F, F]))
    seq(await op(w, 'u'), sp(fsp, 'unlink').mockRejectedValueOnce(eC('EBUSY')), await op(w, 'u', 1))
    eq([w.isLatched('u'), has('u'), cor.isLatched('a-0')], [F, T, T])
    await wF(() => eq([has('b', lf), has('u')], [F, F]))
    const [jC, hC] = [(n: string) => join(cD, n), (k: string) => has(k, cf)]
    const oC = (h: fs.promises.FileHandle, fn: () => unknown, cl = h.close.bind(h)) =>
      Object.assign(h, { close: () => cl().finally(fn) })
    const stag = async (d: string, stop: boolean, c = 0) => {
      const [[r1, g1, r2, g2, g0, d2], rS, s] = [bs(6), sp(fsp, 'readdir'), mk(`${d}.json`)]
      const hd = (h: Br, g: Br) =>
        rS.mockImplementationOnce((...a) => oR(...a).then(async (r) => (h[1](), await g[0], r)))
      seq(hd(r1, g1), hd(r2, g2), s.latch('h'), await r1[0])
      await ([...Array(511)].forEach((_, i) => s.latch(`${i}`)), wF(() => eq(fN(d), 512))).then(tk)
      const k = () => ++c === 2 && (rst(), setImmediate(d2[1]))
      sp(fsp, 'open').mockImplementation((...a) => g0[0].then(() => oO(...a)).then((x) => oC(x, k)))
      seq(s.latch('h511'), s.latch('h512'), g1[1](), await r2[0], g0[1]())
      return (await d2[0], await ((f) => (g2[1](), f))(s.flush(stop)), lsS(d))
    }
    const [n2, pre] = [(await stag(`${cD}2`, T)).length, await stag(cD, F)]
    eq([(await al([op(mk(cf), 'x1'), op(mk(cf), 'x2')]), pre.length), n2, fN(cD)], [512, 512, 512])
    const cS = (W(jC(pre.find((n) => !fs.existsSync(jC(n)))!), ''), mk(cf))
    eq([fN(cD), hC('x1'), hC('x2'), cS.isLatched('x1'), cS.isLatched('x2')], [513, T, T, T, T])
    const [bf, sT] = [sp(Buffer, 'from'), sp(fsp, 'stat'), await cS.hydrate(), await cS.flush()]
    eq([decN(bf.mock.calls), cn(sT), (rst(), fN(cD))], [513, 0, 512])
    eq((sp(fsp, 'open').mockRejectedValueOnce(eC('EBUSY')), await op(cS, 'x3'), fN(cD)), 512)
    await wF(() => eq([hC('x3'), fN(cD) <= 512], [T, T]))
    seq(await op(mk(cf), 'x4', 2), eq([fN(cD), hC('x4')], [512, T]))
    const ul1 = (pat: string, run: (p: fs.PathLike) => Promise<void>, s = sp(fsp, 'unlink')) =>
      s.mockImplementation((p) => (String(p).startsWith(pat) ? (s.mockRestore(), run(p)) : oU(p)))
    const hUl = (pat: string, [h, g]: Br[]) => ul1(pat, (p) => (h[1](), g[0].then(() => oU(p))))
    const q = (s: string, g: string, d = cD) => W(join(d, `${s}.0000000000000${g}-00000000.v2`), '')
    for (const c of ['40me', '10mi', '41mm', '11mq']) {
      const [t, h, ex, preR] = [+c[0], +c[1], c.slice(2), new Set(lsS(cD))]
      const [[uh, ug, ch, cg, bu], m, p1, p2] = [bs(5), t > 1 ? 4 : 2, mk(cf), mk(cf)]
      const r0 = (await op(mk(cf), c), lsS(cD).find((n) => !preR.has(n))!)
      const rP = jC(`${r0.split('.')[0]}.${t > 1 ? 'zzzzzzzzz' : '00000000000001'}-ffffffff.v2`)
      seq(fs.renameSync(jC(r0), rP), fs.utimesSync(rP, m, m), addC(ug[1], cg[1]))
      const ut = (p: fs.PathLike) => () => (fs.utimesSync(p, t, t), h && (ch[1](), cg[0]))
      mO((p, ...a) => oO(p, ...a).then((x) => oC(x, ut(p))))
      seq(hUl(rP, [uh, ug]), q(ex, '2'), await p1.hydrate(), await uh[0], p2.latch(c))
      seq(h && (await ch[0], ul1(jC(`${ex}.`), (p) => oU(p).finally(bu[1])), await p2.hydrate()))
      seq(h && (await bu[0], cg[1]()), await p2.flush(), ug[1](), await p1.flush())
      eq([p2.isLatched(c), hC(c), fN(cD)], [T, T, 512])
    }
    const eq2 = (v: string[]) => v.length === 2 && v[0] === v[1]
    const hf = async (p = cf, s = mk(p)) => (await s.hydrate(), s.flush())
    const dM = (q('me', '1'), q('me', '2'), await hf(), lsS(cD))
    eq([fN(cD), hC('a'), dM.some((n) => n.startsWith('me.'))], [512, F, F])
    const hu2 = (b: Br[], v: string[], n = 0) =>
      mU((p, s = String(p)) =>
        s.endsWith('.v2') ? (v.push(s), b[n++][1](), b[2][0].then(() => oU(p))) : oU(p)
      )
    const x2 = (a: S, b: S, m = 0) => al([a, b].map((s) => (m > 1 ? s.hydrate() : s.flush(!m))))
    const w2 = async ([a, b, c]: Br[], d = 0) => (await al([a[0], b[0]]), d && (await tk()), c[1]())
    const [br2, bU2, vs2, sA2, sB2] = [bs(3), bs(3), Array<string>(), mk(cf), mk(cf)]
    let rN = (sp(Date, 'now').mockReturnValue(1e11), fs.unlinkSync(jC(dM[0])), 0)
    const gR = () => (++rN < 3 ? (br2[rN - 1][1](), br2[2][0]) : tk())
    sp(fsp, 'readdir').mockImplementation((...a) => gR().then(() => oR(...a)))
    seq(addC(br2[2][1], bU2[2][1]), hu2(bU2, vs2), sA2.latch('kA2'), sB2.latch('kB2'))
    seq(await w2(br2, 1), await w2(bU2), await x2(sA2, sB2), rst())
    eq([eq2(vs2), fN(cD), [hC('kA2'), hC('kB2')].sort()], [T, 512, [F, T]])
    const [bU, vs, sA, sB, u1] = [bs(3), Array<string>(), mk(cf), mk(cf), bs(2)]
    seq(lsS(cD).slice(0, 2).map(jC).forEach(fs.unlinkSync), q('me', '1'), q('mi', '2'))
    seq(await x2(sA, sB, 2), addC(bU[2][1], u1[1][1]), hUl(jC('me.'), u1), sB.unlatch('a'))
    seq(await u1[0][0], hu2(bU, vs), sA.latch('kA'), await bU[0][0], await sB.hydrate())
    seq(await bU[1][0], bU[2][1](), u1[1][1](), await x2(sA, sB), rst())
    eq([eq2(vs), fN(cD), hC('a'), hC('b')], [T, 512, F, T])
    let [sD, [h0, g, j], dnD, n] = [mk(cf), bs(3), sp(Date, 'now').mockReturnValue(1), br()]
    const rE = sp(fsp, 'readdir').mockImplementationOnce((...a) => oR(...a).finally(j[1]))
    mO((...a) => oO(...a).then((x) => oC(x, () => (h0[1](), g[0]))))
    seq(addC(g[1]), sD.latch('c'), await h0[0], dnD.mockRestore(), await sD.hydrate(), await j[0])
    const bfE = (await tk(), eq([fN(cD), hC('b')], [513, T]), fkT(), sp(Buffer, 'from'))
    mU((p) => (String(p).endsWith('.v2') ? (n[1](), Promise.reject(eC('EIO'))) : oU(p)))
    const goE = (k: string) => ((n = br()), sD.unlatch(k), n[0].then(tk).then(tk))
    await ['x1', 'x2', 'x3', 'x4'].reduce((p, k) => p.then(() => goE(k)), tk())
    seq(eq([cn(rE), decN(bfE.mock.calls), fN(cD), hC('b')], [5, 4, 513, T]), rst())
    eq([(g[1](), await sD.flush(T), fN(cD)), hC('b'), hC('c')], [512, T, F])
    const [df, dD, s4] = (vi.useRealTimers(), [jp('dup.json'), jp('dup'), mk(jp('dup.json'))])
    const ss = (fs.mkdirSync(dD), [...dM.slice(0, 410).map((n) => n.split('.')[0]), 'pi'])
    const r4 = (p: fs.PathLike) => (Reflect.set(fs, 'readdirSync', lsS), lsS(p, 'utf8').sort())
    const bf4 = (ss.map((s) => [...Array(10)].map((_, j) => q(s, `${j}`, dD))), sp(Buffer, 'from'))
    const h4 = (Reflect.set(fs, 'readdirSync', r4), await s4.hydrate(), s4.isLatched('z'))
    eq([h4, decN(bf4.mock.calls), (await s4.flush(T), fN(dD)), has('z', df)], [T, 411, 411, T])
    const [wf2, wD, hW] = [jp('warm.json'), jp('warm'), (k: string) => has(k, jp('warm.json'))]
    const [wA, wB, wU, wVs] = [mk(wf2), mk(wf2), bs(3), Array<string>()]
    const rdA = (rst(), await x2(wA, wB, 2), sp(fsp, 'readdir'))
    await [...Array(10)].reduce((p, _, i) => p.then(() => op(i % 2 ? wB : wA, `a${i}`)), tk())
    seq(eq([cn(rdA), hW('a9')], [0, T]), rst(), await op(wA, 'h-w'), await op(wB, 'h-w'))
    seq(addC(wU[2][1]), hu2(wU, wVs), await x2(wA, wB, 2), await w2(wU), await x2(wA, wB, 1), rst())
    sp(crypto, 'randomBytes').mockImplementationOnce(() => die(eC('EIO')))
    seq(eq([eq2(wVs), hW('h-w'), fN(wD)], [T, T, 11]), await op(wA, 'h-w', 1))
    seq(eq([hW('h-w'), fN(wD)], [F, 10]), wA.latch('h-rb'), await wA.flush(), eq(hW('h-rb'), F))
    seq(await wF(() => eq(hW('h-rb'), T)), W(join(wD, 'a.1ffffffff0bdc0-00000000.v2'), ''))
    seq(await wA.hydrate(), await op(wA, 'h-m'))
    const okS = (n: string) => n[1] === '.' || +`0x${n.split('.')[1].slice(0, 14)}` < 2 ** 52
    eq([(await op(mk(wf2), 'h-m2'), ['a0', 'h-m', 'h-m2'].every(hW)), lsS(wD).every(okS)], [T, T])
    let [t0, clk, n0] = [Date.now() + 1e6, Date.now() + 101e4, fN(wD)]
    sp(Date, 'now').mockImplementation(() => clk)
    seq(await op(wB, 'Z'), await op(wB, 'Z', 1), (clk = t0), await op(wA, 'Z'))
    const ov = async (k: string, pat: string, tB: number, tA: number, [h, g] = bs(2)) => {
      seq(addC(g[1]), (clk = tB), await op(wB, k), hUl(join(wD, pat), [h, g]), wB.unlatch(k))
      seq(await h[0], (clk = tA), await op(wA, k), await wA.hydrate(), await wA.flush())
      seq(await wB.hydrate(), await hf(wf2), g[1](), await wB.flush())
    }
    seq(eq([hW('Z'), fN(wD)], [T, n0 + 1]), await ov('X', 'la.', t0 + 1e4, t0 + 2e4))
    seq(eq([hW('X'), fN(wD)], [T, n0 + 2]), await ov('Y', 'le.', t0 + 4e4, t0 + 1e4))
    seq(eq(hW('Y'), F), (clk = t0 + 5e4), await op(wA, 'Y'), eq([hW('Y'), fN(wD)], [T, n0 + 3]))
    const w3 = (['readdir', 'open', 'unlink'] as const).map((k) => sp(fsp, k).mockClear())
    seq(await op(wA, 'Y'), eq([w3.map(cn), hW('Y')], [[0, 0, 0], T]), rst())
    let [fS, ef, s, eK, M] = [0, jp('eio.json'), Array<string>(), ['e0', 'e1', 'e2'], Map.prototype]
    const rs = (fkT(), mU(async (p) => die((s.push(String(p)), eC('EIO')))), mk(ef))
    const rk = async (k: string) => seq(rs.latch(k), await vi.runAllTimersAsync(), await rs.flush())
    const [b0, ms] = [(await eK.reduce((p, k) => p.then(() => rk(k)), tk()), s.length), M.set]
    let [nm, v, fn] = (addC(() => (M.set = ms)), [new Map(), M.values, M.forEach])
    const H = (x: typeof M, b: unknown) =>
      typeof b === 'string' && b.endsWith('.v2') ? (nm = x) : x.has('e1') && x.has('e2') && ++fS
    const px = <T extends (...a: never[]) => unknown>(f: T) =>
      new Proxy(f, { apply: (t, x: typeof M, a) => (H(x, a[1]), Reflect.apply(t, x, a)) })
    const rM = (([M.values, M.forEach] = [px(v), px(fn)]), () => ([M.values, M.forEach] = [v, fn]))
    seq(addC(rM), await rk('e0'), rM(), rst(), await al(eK.map((k) => op(rs, k))), (M.set = px(ms)))
    eq([b0, s.length - b0, s.slice(b0).every((p) => p === s[b0]), fS], [12, 4, T, 0])
    const nF = (await rs.hydrate(), mU(async () => die(eC('EIO'))), rs.unlatch('e0'), nm)
    const fe = (await vi.runAllTimersAsync(), await rs.flush(), [rs.isLatched('e0'), nF.has('e0')])
    const [a, B] = (vi.useRealTimers(), rst(), await op(mk(ef), 'u2'), [mk(cf), mk(cf)])
    seq(await rs.hydrate(), eq([...fe, rs.isLatched('e0'), nm.has('e0')], [F, F, F, F]))
    const R = (await B.hydrate(), (i: number) => op(B, `${200 + i}`, 1).then(() => op(a, `n${i}`)))
    seq(await [...Array(100)].reduce((p, _, i) => p.then(() => R(i)), a.hydrate()), (M.set = ms))
    eq([nm.size <= 512, nm.has('200'), a.isLatched('200'), hC('200'), fN(cD)], [T, F, T, F, 512])
    const Z = [sp(fs, 'statSync'), sp(fs, 'readdirSync'), sp(fr, 'readNodeFileSyncWithinLimit')]
    eq((await op(a, '200'), [Z.map(cn), hC('200'), nm.size < 513, fN(cD)]), [[0, 0, 0], T, T, 512])
    const [eacc, orig, es, key] = (rst(), [eC('EACCES'), fs.statSync, mk(), `${'B'.repeat(43)}=`])
    const s1 = sp(fs, 'statSync').mockImplementation((...a) =>
      String(a[0]) === dir ? (s1.mockRestore(), die(eacc)) : Reflect.apply(orig, fs, a)
    )
    sp(fs, 'readdirSync').mockImplementationOnce(() => die(eacc))
    const gE = async () => (await es.hydrate(), es.isLatched('a-0'))
    eq([await gE(), await gE(), await gE(), wN >= 3, eK.every((k) => has(k, ef))], [F, F, T, T, T])
    const [u, errs, onU] = [Array<unknown>(), Array<string>(), (e: unknown) => void u.push(e)]
    addC((process.on('unhandledRejection', onU), () => void process.off('unhandledRejection', onU)))
    const [pu, sn] = [(e: Error) => errs.push(e.message), () => die(E('boom'))]
    const b = { sealAuth: async () => 'a', isSettled: () => F, send: sn, handshake: mkHs(key) }
    const q1 = { ...b, serializedStatusRequest: null, requestId: 'r1', statusRequestId: null }
    const q2 = { ...q1, sendRequestedRpc: N, refreshTimeout: N, finishError: pu, finishResponse: N }
    const s0 = { ...b, serializedRequest: '{}', requestId: 's1', fail: pu, onAuthenticated: N }
    new SubRouter({ ...s0, callbacks: { onResponse: N } }).handleFrame(Buffer.from(rdy), F)
    seq(new ReqRouter(q2).handleFrame(rdy), await wF(() => eq([u, errs], [[], ['boom', 'boom']])))
    seq(W(file, `{"version":1,"hosts":["${key}"]}`), configureRemoteRuntimeE2EEV2HostLatch(null))
    let [prev, cO] = [ae.hasAppEnvironment() ? ae.getAppEnvironment() : null, async () => {}]
    addC(() => cO().finally(() => void (prev && ae.setAppEnvironment(prev))))
    let [q0, gp, [x, y]] = [F, (n: string) => (n === 'userData' ? userDataPath : tmpdir()), bs(2)]
    const e1 = { getPath: gp, getAppPath: () => '.', getVersion: () => '0', onWillQuit: N }
    ae.setAppEnvironment({ ...e1, isPackaged: () => F, exit: N, getAppMetrics: () => [] })
    const h1 = { userDataPath, supervised: F, options: {}, prepareCliLauncher: async () => {} }
    const h2 = { ...h1, runQuitHandlers: N, prepareSecrets: async () => die(eC('stop')) }
    const [rc, setO] = [Array<(s: { failed: boolean }) => unknown>(), (c: typeof cO) => (cO = c)]
    const act = actRt(h2, (c) => void rc.push(c), new Shutdown(), setO)
    eq([(await fail(act, 'stop'), ls().isLatched(key)), mkHs(key).framing], [T, 'v2'])
    void (mO((...a) => (x[1](), y[0].then(() => oO(...a)))), addC(y[1]), ls().latch('k2'))
    const dr = (await x[0], al(rc.toReversed().map((c) => c({ failed: F }))).then(() => (q0 = T)))
    eq([(await tk(), q0), has('k2'), (y[1](), await dr, q0), has('k2')], [F, F, T, T])
  })
  it.each(['hello', 'ready', 'auth-reply'] as const)('replaces sockets at %s', async (stage) => {
    const go = async (s: Awaited<ReturnType<typeof staged>>) =>
      seq(await s.paused, eq(await ping(s.host), 'pong'), s.release())
    for (const C of [SharedConn, ReqConn]) {
      const [s, max] = [await staged(stage), stage < 'h' ? 99 : +(stage > 'i')]
      const [c, h] = [new C(s.host.connection), s.host]
      const [p] = [c.request('status.ping', U, 5e3), await go(s)]
      seq(eq([(await p).ok, h.requests, h.stats()[0] <= max], [T, [v2, v2], T]), c.close())
    }
    const [s, [got, resG], cl] = [await staged(stage), br(), Array<unknown>()]
    const cb = { onText: () => resG(), onBinary: N, onClose: (e: Error) => cl.push(e) }
    const [pass] = await Promise.all([openPt(s.host.connection, [], cb, { timeoutMs: 5e3 }), go(s)])
    eq(pass.send('{"id":"p1","deviceToken":"device-token","method":"status.ping"}'), T)
    seq(await got, eq([cl.length, s.host.requests.at(-1)], [0, v2]), pass.close())
  })
})
