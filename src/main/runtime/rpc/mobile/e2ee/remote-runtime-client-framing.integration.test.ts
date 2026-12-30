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
import { activateBackendRuntime } from '../../../../backend/core-runtime-activation'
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
const [noop, barrier, sp] = [() => {}, () => Promise.withResolvers<void>(), vi.spyOn]
const [eq, seq] = [(a: unknown, b: unknown) => expect(a).toEqual(b), (...a: unknown[]) => void a]
const { configureRemoteRuntimeE2EEV2HostLatch, remoteRuntimeE2EEV2HostLatchStore: ls } = lm
const [mkHs, v2] = [framing.createRemoteRuntimeClientHandshake, 'status.ping over v2']
const [createRemoteRuntimeClientHandshake, rdy] = [mkHs, '{"type":"e2ee_ready"}']
const latch = (h: TestHost) => ls().latch(h.connection.hostPublicKeyB64)
const fail = (p: unknown, re?: string | RegExp) => expect(p).rejects.toThrow(re)
const [subCb, cleanups] = [{ onResponse: noop, onError: noop }, Array<() => Promise<void> | void>()]
const sub = (h: TestHost, cb: typeof subCb & { onClose?: () => void } = subCb, ms = 5e3) =>
  subscribeRemoteRuntimeTransport(h.connection, 'test.subscribe', undefined, ms, cb)
const own = (h: TestHost, ms = 5e3) => ownReq(h.connection, 'status.ping', undefined, ms)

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
    if (hooks?.beforeReply) {
      let [out, q, s] = [0, Promise.resolve(), ws.send.bind(ws)]
      Reflect.set(ws, 'send', (...a: unknown[]) => {
        const [i, fn] = [out++, () => void (ws.readyState === ws.OPEN && Reflect.apply(s, ws, a))]
        q = q.then(() => hooks.beforeReply?.(connIndex, i)).then(fn)
      })
    }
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

function staged(stage: 'hello' | 'ready' | 'auth-reply', extra?: Hooks) {
  const [p, r] = [barrier(), barrier()]
  const fn = (c: number, o = 0) => (c === 1 && o === +(stage < 'h') ? (p.resolve(), r.promise) : 0)
  const h: Hooks = { ...extra, [stage === 'hello' ? 'holdUpgrade' : 'beforeReply']: fn }
  return startHost('current', undefined, h).then((host) => ({ host, paused: p, release: r }))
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
  await (vi.restoreAllMocks(), vi.useRealTimers(), Promise.all(cleanups.splice(0).map((f) => f())))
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
    for (const k of ['current', 'pre-v2', 'v2-without-token-capabilities'] as const) {
      const [h, d] = [await startHost(k), barrier()]
      const s = await sub(h, { onResponse: d.resolve, onError: noop })
      seq(await d.promise, eq(h.authFramings, [k === 'current' ? 'v2' : 'legacy']), s.close())
    }
    const [kp, err] = [nacl.box.keyPair(), remoteRuntimeReadyError('downgrade_refused')!]
    const dH: Hooks = { onHello: ({ ws }) => (ws.send(rdy), 1) }
    const rH: Hooks = { onHello: ({ hello, ws }) => !hello.publicKeyB64 && (ws.close(4001), 1) }
    const [down, ref] = [await startHost('current', kp, dH), await startHost('current', kp, rH)]
    seq(latch(down), await fail(ping(down)), await fail(ping(ref), /E2EE v2/), await fail(sub(ref)))
    eq([down.stats()[1], down.requests, ref.requests], [1, [], ['status.get over legacy']])
    const [z, h] = [sp(ls(), 'isLatched').mockReturnValue(null), mkHs(`${'A'.repeat(43)}=`)]
    const c = mkHs(ref.connection.hostPublicKeyB64, { latchedHostCheck: true })
    seq(expect(() => h.helloText()).toThrow(/latched to E2EE v2/), eq(c.v2Refusal(err), null))
    eq([h.v2Refusal(err), h.acceptReadyText(rdy)], (z.mockRestore(), [null, 'downgrade_refused']))
    let [o, k, closed, dh, d, allC] = [0, 0, 0, await startHost('current'), barrier(), barrier()]
    const d0 = { onText: noop, onBinary: noop, onAnswer: noop, onAuthenticated: d.resolve }
    const d1 = { ...d0, onTransportOpen: () => ++o, onAuthenticating: () => latch(dh) }
    const r = openDirect(dh.connection, { clientCapabilities: [] })({ ...d1, onClosed: () => ++k })
    seq(await d.promise, r.ok && r.channel.close())
    eq([r.ok, o, k, dh.stats()[0], dh.authFramings], [true, 1, 0, 1, ['v2']])
    const ab = await staged('ready', { onClose: () => ++closed >= 2 && allC.resolve() })
    const [c1, ac1] = [new ReqConn(ab.host.connection), new AbortController()]
    const [r1] = [c1.request('status.ping', undefined, 5e3, ac1.signal), await ab.paused.promise]
    seq(ac1.abort(new Error('all cancelled')), await fail(r1, 'all cancelled'))
    seq(eq(await ping(ab.host), 'pong'), ab.release.resolve(), await allC.promise)
    eq([ab.host.stats()[2], ab.host.stats()[1], c1.close()], [0, 2, undefined])
    const [p2, r2, ac2] = [barrier(), barrier(), new AbortController()]
    const m = await staged('ready', { holdUpgrade: (c) => c === 2 && (p2.resolve(), r2.promise) })
    const [c2, wFn] = [new ReqConn(m.host.connection), rw.waitForRemoteRuntimeRequestReady]
    const rq = (ms = 5e3, s?: AbortSignal) => c2.request('status.ping', undefined, ms, s)
    const [sR, lR, aR] = [rq(80), rq(), rq(5e3, ac2.signal)]
    seq(await m.paused.promise, ac2.abort(new Error('cancelled')), await fail(aR, 'cancelled'))
    seq(latch(m.host), m.release.resolve(), await p2.promise, await fail(sR, /Timed out/))
    eq([(r2.resolve(), (await lR).ok), m.host.requests, c2.close()], [true, [v2], undefined])
    for (const n of [10, 100]) {
      const ws = new Set<rw.RemoteRuntimeRequestReadyWaiter>()
      const [del, cs] = [sp(ws, 'delete'), [...Array(n)].map(() => new AbortController())]
      const [exp, surv] = [cs.map((c) => wFn(ws, c.signal)), wFn(ws)]
      ;(n === 100 ? cs.toReversed() : cs).forEach((c) => c.abort(new Error('e')))
      seq(await Promise.allSettled(exp), eq([del.mock.calls.length, ws.size], [n, 1]))
      seq(rw.resolveRemoteRuntimeRequestReadyWaiters(ws), eq([await surv, ws.size], [undefined, 0]))
    }
    for (const mode of ['own', 'sub'] as const) {
      const [p0, r0, ev, f] = [barrier(), barrier(), Array<unknown>(), () => void ev.push(1)]
      const h = await startHost('current', undefined, {
        onHello: (a) => a.connIndex === 1 && !a.hello.publicKeyB64 && (a.ws.close(4001), 1),
        beforeReply: (c, o) => (c === 2 && o === 0 ? (p0.resolve(), r0.promise) : 0)
      })
      const p = mode === 'own' ? own(h) : sub(h, { onResponse: noop, onError: f, onClose: f })
      const res = (await p0.promise, latch(h), r0.resolve(), await p)
      seq('close' in res && res.close(), eq([ev, h.authFramings], [[], ['v2']]))
    }
    let [t, hN, pN] = [1e3, 0, 0]
    sp(performance, 'now').mockImplementation(() => t)
    const expH = (dt: number): Hooks => ({ onHello: ({ ws }) => ((t += dt), ws.close(4001), 1) })
    const tOut = (p: unknown) =>
      expect(p).rejects.toMatchObject({ code: 'runtime_timeout', data: { requestSent: false } })
    for (const k of ['pre-v2', 'current'] as const) {
      const h = await startHost(k, undefined, expH(60))
      seq(await tOut(k < 'p' ? (latch(h), own(h, 50)) : sub(h, undefined, 50)), eq(h.stats()[1], 1))
    }
    const [hsSpy, pt] = [sp(framing, 'createRemoteRuntimeClientHandshake'), await staged('ready')]
    hsSpy.mockImplementation((k, o) => ((t += ++hN === 2 ? 60 : 0), mkHs(k, o)))
    const ptP = openPt(pt.host.connection, [], { ...d0, onClose: noop }, { timeoutMs: 50 })
    seq(await pt.paused.promise, latch(pt.host), pt.release.resolve(), await tOut(ptP))
    const ownH = (hsSpy.mockRestore(), await startHost('current', undefined, expH(49.6)))
    const oP = (latch(ownH), reqPrep.prepareRuntimeSocketRequest)
    const pS = sp(reqPrep, 'prepareRuntimeSocketRequest')
    pS.mockImplementation((...a) => ((t += ++pN === 2 ? 0.5 : 0), oP(...a)))
    seq(await tOut(own(ownH, 50)), eq([pt.host.stats()[1], ownH.stats()[1]], [1, 1]))
    const [jp, wf, fsp] = [(x: string) => join(userDataPath, x), writeFileSync, fs.promises]
    const [file, oUl, oOp] = [jp(lm.REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME), fsp.unlink, fsp.open]
    const [dir, bs] = [file.slice(0, -5), (n: number) => Array.from({ length: n }, barrier)]
    type S = lm.NodeE2EEV2HostLatchStore
    const reg = (s: S) => (cleanups.push(() => s.flush(true)), s)
    const mk = (p = file) => reg(lm.createNodeE2EEV2HostLatchStore(p))
    const has = (k: string, p = file) => Boolean(mk(p).isLatched(k))
    const fN = (d: string, x = '.v2') => fs.readdirSync(d).filter((n) => n.endsWith(x)).length
    const op = (s: S, k: string, m = 0) => (m === 1 ? s.unlatch(k) : s.latch(k), s.flush(m > 1))
    const eC = (c: string) => Object.assign(new Error(c), { code: c })
    const rej = (k: 'open' | 'unlink') => sp(fsp, k).mockRejectedValueOnce(eC('EBUSY'))
    const die = (e: unknown): never => {
      throw e
    }
    const [ac, cl] = (vi.restoreAllMocks(), [new AbortController(), Array<Promise<unknown>>()])
    const run = (p: string, m: number, d = barrier(), o = { timeout: 15e3, signal: ac.signal }) => {
      const s0 = `import { configureRemoteRuntimeE2EEV2HostLatch as c, remoteRuntimeE2EEV2HostLatchStore as g } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts')).href)};c(${JSON.stringify(userDataPath)});const s=g();for(let i=0;i<15;i++)s.latch(${JSON.stringify(p)}+i);if(${m}){await new Promise((r)=>setTimeout(r,${m}));s.latch(${JSON.stringify(p)}+'paused')}await s.flush()`
      const cb = (e: Error | null) => (e ? d.reject(e) : d.resolve())
      const ch = execFile(process.execPath, ['--import', 'tsx', '-e', s0], o, cb)
      return (cl.push(new Promise((r) => ch.once('close', r))), d.promise)
    }
    const ps = [run('a-', 50), run('b-', 0)]
    await Promise.all(ps).finally(() => (ac.abort(), Promise.allSettled([...ps, ...cl])))
    const [f0, warn] = [mk(), sp(console, 'warn').mockImplementation(noop)]
    const ok2 = [...Array(15).keys()].every((i) => f0.isLatched(`a-${i}`) && f0.isLatched(`b-${i}`))
    const cor = (eq([ok2, f0.isLatched('a-paused')], [true, true]), wf(file, '{bad-json'), mk())
    const leg = (await cor.hydrate(), wf(file, '{"version":1,"hosts":["lC"]}'), mk())
    const [rd, st] = (await leg.hydrate(), [sp(fs, 'readdirSync'), sp(fs, 'statSync')])
    const [lr, wt] = [sp(fr, 'readNodeFileSyncWithinLimit'), sp(Atomics, 'wait')]
    const cn = (s: { mock: { calls: unknown[] } }) => s.mock.calls.length
    const clr = () => [rd, lr, st].forEach((s) => s.mockClear())
    const hyd = async () => (clr(), await leg.hydrate(), [cn(rd), cn(lr)])
    const w = (eq(await hyd(), [0, 0]), mk())
    seq(await op(w, 'pC'), eq([...(await hyd()), leg.isLatched('pC')], [1, 0, true]))
    seq(await op(w, 'pC', 1), eq([...(await hyd()), leg.isLatched('pC')], [1, 0, false]))
    eq([...(wf(file, '{"hosts":["lC","lD"]}'), await hyd()), leg.isLatched('lD')], [0, 1, true])
    seq(clr(), leg.latch('mut-k'), leg.unlatch('mut-k'))
    eq([[st, rd, lr, wt].map(cn), await leg.flush()], [[0, 0, 0, 0], undefined])
    const b4 = ([rd, lr, st, wt].forEach((s) => s.mockRestore()), await op(leg, 'lC', 1), has('lC'))
    const j = (await op(mk(), 'lC'), JSON.parse(readFileSync(file, 'utf8')).hosts)
    eq([b4, has('lC'), j, fN(dir, '.off')], [false, true, ['lC', 'lD'], 0])
    eq([(wf(join(dir, 'me.v2'), ''), has('a')), (await op(mk(), 'a', 1), has('a'))], [true, false])
    seq(await op(w, 'st'), await op(leg, 'st', 1), wf(file, '{"hosts":["lC","lD","lL"]}'))
    seq(await op(leg, 'lL', 1), eq([has('st'), has('lL')], [false, false]))
    const [lf, lj] = [join(userDataPath, 'le.json'), '{"version":1,"hosts":["a","b"]}']
    const [sK, sC] = (wf(lf, lj), [mk(lf), mk(lf)])
    seq(await sK.hydrate(), wf(lf, '{bad'), await sK.hydrate(), await op(sK, 'a', 1))
    seq(await op(sC, 'b', 1), wf(lf, lj), eq([has('a', lf), sC.isLatched('b')], [false, false]))
    seq(await op(w, 'retry-u'), rej('unlink'), await op(w, 'retry-u', 1))
    eq([w.isLatched('retry-u'), has('retry-u'), cor.isLatched('a-0')], [false, true, true])
    await vi.waitFor(() => eq([has('b', lf), has('retry-u')], [false, false]))
    const [cf, cD, jC] = [jp('cap.json'), jp('cap'), (n: string) => join(jp('cap'), n)]
    const hC = (k: string) => has(k, cf)
    const [oR, tk] = [fsp.readdir.bind(fsp), () => new Promise((r) => setImmediate(r))]
    const onCl = (h: fs.promises.FileHandle, fn: () => unknown, cl = h.close.bind(h)) =>
      Object.assign(h, { close: () => cl().finally(fn) })
    const stag = async (d: string, stop: boolean, c = 0) => {
      const [[r1, g1, r2, g2, gO, d2], rS, s] = [bs(6), sp(fsp, 'readdir'), mk(`${d}.json`)]
      const hold = (h: typeof r1, g: typeof r1, m = rS.mockImplementationOnce.bind(rS)) =>
        m((...a) => oR(...a).then(async (r) => (h.resolve(), await g.promise, r)))
      seq(hold(r1, g1), hold(r2, g2), s.latch('h-0'), await r1.promise)
      ;[...Array(511)].forEach((_, i) => s.latch(`h-${i + 1}`))
      await vi.waitFor(() => eq(fN(d), 512)).then(tk)
      const ok2 = () => ++c === 2 && (oS.mockRestore(), rS.mockRestore(), setImmediate(d2.resolve))
      const oS = sp(fsp, 'open')
      oS.mockImplementation((...a) => gO.promise.then(() => oOp(...a)).then((x) => onCl(x, ok2)))
      seq(s.latch('h-512'), s.latch('h-513'), g1.resolve(), await r2.promise, gO.resolve())
      return (await d2.promise, await ((f) => (g2.resolve(), f))(s.flush(stop)), fs.readdirSync(d))
    }
    const [n2, pre] = [(await stag(`${cD}2`, true)).length, await stag(cD, false)]
    await Promise.all([op(mk(cf), 'h-514'), op(mk(cf), 'h-515')])
    eq([pre.length, n2, fN(cD), has('h-514', cf), has('h-515', cf)], [512, 512, 512, true, true])
    const cS = (wf(jC(pre.find((n) => !fs.existsSync(jC(n)))!), ''), mk(cf))
    eq([fN(cD), cS.isLatched('h-514'), cS.isLatched('h-515')], [513, true, true])
    const [bf, sT] = [sp(Buffer, 'from'), sp(fsp, 'stat'), await cS.hydrate(), await cS.flush()]
    eq([bf.mock.calls.filter((a) => Array.isArray(a[0])).length, cn(sT)], [513, 0])
    eq([(bf.mockRestore(), fN(cD)), (rej('open'), await op(cS, 'h-516'), fN(cD))], [512, 512])
    await vi.waitFor(() => eq([has('h-516', cf), fN(cD) <= 512], [true, true]))
    seq(await op(mk(cf), 'h-stop', 2), eq([fN(cD), has('h-stop', cf)], [512, true]))
    const ul1 = (pat: string, run: (p: fs.PathLike) => Promise<void>, s = sp(fsp, 'unlink')) =>
      s.mockImplementation((p) => (String(p).startsWith(pat) ? (s.mockRestore(), run(p)) : oUl(p)))
    const hUl = (pat: string, [h, g]: ReturnType<typeof bs>) =>
      ul1(pat, (p) => (h.resolve(), g.promise.then(() => oUl(p))))
    const q = (s: string, g: string, d = cD) =>
      wf(join(d, `${s}.0000000000000${g}-00000000.v2`), '')
    for (const c of ['40me', '10mi', '41mm', '11mq']) {
      const [t, h, ex, preR] = [+c[0], +c[1], c.slice(2), new Set(fs.readdirSync(cD))]
      const [[uh, ug, ch, cg, bu], m, p1, p2] = [bs(5), t > 1 ? 4 : 2, mk(cf), mk(cf)]
      const r0 = (await op(mk(cf), c), fs.readdirSync(cD).find((n) => !preR.has(n))!)
      const rP = jC(`${r0.split('.')[0]}.${t > 1 ? 'zzzzzzzzz' : '00000000000001'}-ffffffff.v2`)
      seq(fs.renameSync(jC(r0), rP), fs.utimesSync(rP, m, m), cleanups.push(ug.resolve, cg.resolve))
      seq(hUl(rP, [uh, ug]), q(ex, '2'), await p1.hydrate())
      const ut = (p: fs.PathLike) => () => (fs.utimesSync(p, t, t), h && (ch.resolve(), cg.promise))
      sp(fsp, 'open').mockImplementationOnce((p, ...a) => oOp(p, ...a).then((x) => onCl(x, ut(p))))
      seq(await uh.promise, p2.latch(c), h && (await ch.promise))
      seq(h && (ul1(jC(`${ex}.`), (p) => oUl(p).finally(bu.resolve)), await p2.hydrate()))
      seq(h && (await bu.promise, cg.resolve()), await p2.flush(), ug.resolve(), await p1.flush())
      eq([p2.isLatched(c), hC(c), fN(cD)], [true, true, 512])
    }
    const eq2 = (v: string[]) => v.length === 2 && v[0] === v[1]
    const hf = async (p = cf, s = mk(p)) => (await s.hydrate(), s.flush())
    const dM = (q('me', '1'), q('me', '2'), await hf(), fs.readdirSync(cD))
    eq([fN(cD), hC('a'), dM.some((n) => n.startsWith('me.'))], [512, false, false])
    const [bU, vs, sA, sB, u1] = [bs(3), Array<string>(), mk(cf), mk(cf), bs(2)]
    const hu2 = (b: typeof bU, v: string[], n = 0) =>
      sp(fsp, 'unlink').mockImplementation((p, s = String(p)) =>
        s.endsWith('.v2') ? (v.push(s), b[n++].resolve(), b[2].promise.then(() => oUl(p))) : oUl(p)
      )
    seq([dM[0], dM[1]].map(jC).forEach(fs.unlinkSync), q('me', '1'), q('mi', '2'))
    seq(await sA.hydrate(), await sB.hydrate(), cleanups.push(bU[2].resolve, u1[1].resolve))
    const uS2 = (hUl(jC('me.'), u1), sB.unlatch('a'), await u1[0].promise, hu2(bU, vs))
    seq(sA.latch('kA'), await bU[0].promise, await sB.hydrate(), await bU[1].promise)
    seq(bU[2].resolve(), u1[1].resolve(), await sA.flush(true), await sB.flush(true))
    eq([(uS2.mockRestore(), eq2(vs)), fN(cD), hC('a'), hC('b')], [true, 512, false, true])
    const [sD, [h0, g, r0], dnD] = [mk(cf), bs(3), sp(Date, 'now').mockReturnValue(1)]
    const [rD, hD] = [sp(fsp, 'readdir'), () => (h0.resolve(), g.promise)]
    rD.mockImplementationOnce((...a) => oR(...a).then((x) => (rD.mockRestore(), r0.resolve(), x)))
    sp(fsp, 'open').mockImplementationOnce((...a) => oOp(...a).then((x) => onCl(x, hD)))
    seq(cleanups.push(g.resolve), sD.latch('c'), await h0.promise, dnD.mockRestore())
    seq(await sD.hydrate(), await r0.promise, await tk(), eq([fN(cD), hC('b')], [513, true]))
    seq(g.resolve(), await sD.flush(true), eq([fN(cD), hC('b'), hC('c')], [512, true, false]))
    const [df, dD, oRds, s4] = [jp('dup.json'), jp('dup'), fs.readdirSync, mk(jp('dup.json'))]
    const ss = (fs.mkdirSync(dD), [...dM.slice(0, 410).map((n) => n.split('.')[0]), 'pi'])
    const r4 = (p: fs.PathLike) => (Reflect.set(fs, 'readdirSync', oRds), oRds(p, 'utf8').sort())
    const bf4 = (ss.map((s) => [...Array(10)].map((_, j) => q(s, `${j}`, dD))), sp(Buffer, 'from'))
    const h4 = (Reflect.set(fs, 'readdirSync', r4), await s4.hydrate(), s4.isLatched('z'))
    const n4 = bf4.mock.calls.filter((a) => Array.isArray(a[0])).length
    seq(await s4.flush(true), eq([h4, n4, fN(dD), has('z', df)], [true, 411, 411, true]))
    const [wf2, wD, hW] = [jp('warm.json'), jp('warm'), (k: string) => has(k, jp('warm.json'))]
    const [wA, wB, wU, wVs, [uH, uG]] = [mk(wf2), mk(wf2), bs(3), Array<string>(), bs(2)]
    const rdA = (bf4.mockRestore(), await wA.hydrate(), await wB.hydrate(), sp(fsp, 'readdir'))
    await [...Array(10)].reduce((p, _, i) => p.then(() => op(i % 2 ? wB : wA, `a${i}`)), tk())
    seq(eq([cn(rdA), hW('a9')], [0, true]), rdA.mockRestore(), await op(wA, 'h-w'))
    const uW = (await op(wB, 'h-w'), cleanups.push(wU[2].resolve, uG.resolve), hu2(wU, wVs))
    seq(await wA.hydrate(), await wB.hydrate(), await wU[0].promise, await wU[1].promise)
    seq(wU[2].resolve(), await wA.flush(), await wB.flush(), uW.mockRestore())
    seq(eq([eq2(wVs), hW('h-w'), fN(wD)], [true, true, 11]), await op(wA, 'h-w', 1))
    sp(crypto, 'randomBytes').mockImplementationOnce(() => die(eC('EIO')))
    seq(eq([hW('h-w'), fN(wD)], [false, 10]), wA.latch('h-rb'), await wA.flush())
    seq(eq(hW('h-rb'), false), await vi.waitFor(() => eq(hW('h-rb'), true)))
    seq(wf(join(wD, 'a.1ffffffff0bdc0-00000000.v2'), ''), await wA.hydrate(), await op(wA, 'h-m'))
    const okS = (n: string) => n[1] === '.' || +`0x${n.split('.')[1].slice(0, 14)}` < 2 ** 52
    const okW = (await op(mk(wf2), 'h-m2'), ['a0', 'h-m', 'h-m2'].every(hW))
    let [t0, clk, n0] = [Date.now() + 1e6, Date.now() + 101e4, fN(wD)]
    const dn = sp(Date, 'now').mockImplementation(() => clk)
    seq(eq([okW, fs.readdirSync(wD).every(okS)], [true, true]), await op(wB, 'Z'))
    seq(await op(wB, 'Z', 1), (clk = t0), await op(wA, 'Z'), eq([hW('Z'), fN(wD)], [true, n0 + 1]))
    seq((clk = t0 + 1e4), await op(wB, 'X'), hUl(join(wD, 'la.'), [uH, uG]), wB.unlatch('X'))
    seq(await uH.promise, (clk = t0 + 2e4), await op(wA, 'X'), await wA.hydrate(), await wA.flush())
    seq(await wB.hydrate(), await hf(wf2), uG.resolve(), await wB.flush(), dn.mockRestore())
    const key = (eq([hW('X'), fN(wD)], [true, n0 + 2]), `${'B'.repeat(43)}=`)
    let [fScan, ef, s] = [0, join(userDataPath, 'eio.json'), Array<string>()]
    const uS = (vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }), sp(fsp, 'unlink'))
    const rs = (uS.mockImplementation(async (p) => die((s.push(String(p)), eC('EIO')))), mk(ef))
    const rk = async (k: string) => seq(rs.latch(k), await vi.runAllTimersAsync(), await rs.flush())
    const b0 = (await rk('e0'), await rk('e1'), await rk('e2'), s.length)
    const [M, v, fn] = [Map.prototype, Map.prototype.values, Map.prototype.forEach]
    const hit = (x: Map<unknown, unknown>) => void (x.has('e1') && x.has('e2') && ++fScan)
    const px = <T extends (...a: never[]) => unknown>(f: T) =>
      new Proxy(f, { apply: (t, x: Map<unknown, unknown>, a) => (hit(x), Reflect.apply(t, x, a)) })
    const rM = (([M.values, M.forEach] = [px(v), px(fn)]), () => ([M.values, M.forEach] = [v, fn]))
    await (async () => seq(await rk('e0'), uS.mockRestore(), await op(rs, 'e0')))().finally(rM)
    seq(await op(rs, 'e1'), await op(rs, 'e2'), await rs.flush(true), vi.useRealTimers())
    const okE = [b0, s.length - b0, s.slice(b0).every((p) => p === s[b0]), fScan]
    eq([...okE, ['e0', 'e1', 'e2'].every((k) => has(k, ef))], [12, 4, true, 0, true])
    const [eacc, origStat, es] = [eC('EACCES'), fs.statSync, mk()]
    const s1 = sp(fs, 'statSync').mockImplementation((...a) =>
      String(a[0]) === dir ? (s1.mockRestore(), die(eacc)) : Reflect.apply(origStat, fs, a)
    )
    sp(fs, 'readdirSync').mockImplementationOnce(() => die(eacc))
    const gE = async () => (await es.hydrate(), es.isLatched('a-0'))
    eq([await gE(), await gE(), await gE(), cn(warn) >= 3], [false, false, true, true])
    const [u, errs] = [Array<unknown>(), Array<string>()]
    const [uEv, onU] = ['unhandledRejection' as const, (e: unknown) => u.push(e)]
    cleanups.push((process.on(uEv, onU), () => void process.off(uEv, onU)))
    const [push, send] = [(e: Error) => errs.push(e.message), () => die(new Error('boom'))]
    const b = { sealAuth: async () => 'a', isSettled: () => false, send, handshake: mkHs(key) }
    const rq1 = { ...b, serializedStatusRequest: null, requestId: 'r1', statusRequestId: null }
    const rq2 = { ...rq1, sendRequestedRpc: noop, refreshTimeout: noop, finishError: push }
    new ReqRouter({ ...rq2, finishResponse: noop }).handleFrame(rdy)
    const s0 = { ...b, serializedRequest: '{}', requestId: 's1', fail: push, onAuthenticated: noop }
    new SubRouter({ ...s0, callbacks: { onResponse: noop } }).handleFrame(Buffer.from(rdy), false)
    await vi.waitFor(() => eq([u.length, errs], [0, ['boom', 'boom']]))
    seq(wf(file, `{"version":1,"hosts":["${key}"]}`), configureRemoteRuntimeE2EEV2HostLatch(null))
    let [prev, cO] = [ae.hasAppEnvironment() ? ae.getAppEnvironment() : null, async () => {}]
    cleanups.push(() => cO().finally(() => void (prev && ae.setAppEnvironment(prev))))
    const gp = (n: string) => (n === 'userData' ? userDataPath : tmpdir())
    const e1 = { getPath: gp, getAppPath: () => '.', getVersion: () => '0', onWillQuit: noop }
    ae.setAppEnvironment({ ...e1, isPackaged: () => false, exit: noop, getAppMetrics: () => [] })
    const h1 = { userDataPath, supervised: false, options: {}, prepareCliLauncher: async () => {} }
    const h2 = { ...h1, runQuitHandlers: noop, prepareSecrets: async () => die(eC('stop')) }
    const [rc, setO] = [Array<(s: { failed: boolean }) => unknown>(), (c: typeof cO) => (cO = c)]
    const act = activateBackendRuntime(h2, (c) => void rc.push(c), new Shutdown(), setO)
    const [oh, og] = (await fail(act, 'stop'), bs(2))
    const hO: typeof oOp = (...a) => (oh.resolve(), og.promise.then(() => oOp(...a)))
    let dn0 = (eq([ls().isLatched(key), mkHs(key).framing], [true, 'v2']), false)
    seq(cleanups.push(og.resolve), sp(fsp, 'open').mockImplementationOnce(hO), ls().latch('k2'))
    const runC = () => Promise.all(rc.toReversed().map((c) => c({ failed: false })))
    const dr = (await oh.promise, runC().then(() => (dn0 = true)))
    eq([(await tk(), +dn0), +has('k2'), (og.resolve(), await dr, +dn0), +has('k2')], [0, 0, 1, 1])
  })
  it.each(['hello', 'ready', 'auth-reply'] as const)('replaces sockets at %s', async (stage) => {
    const go = async (s: Awaited<ReturnType<typeof staged>>) =>
      seq(await s.paused.promise, eq(await ping(s.host), 'pong'), s.release.resolve())
    for (const C of [SharedConn, ReqConn]) {
      const [s, max] = [await staged(stage), stage === 'auth-reply' ? 99 : +(stage > 'h')]
      const [c, h] = [new C(s.host.connection), s.host]
      const [p] = [c.request('status.ping', undefined, 5e3), await go(s)]
      seq(eq([(await p).ok, h.requests, h.stats()[0] <= max], [true, [v2, v2], true]), c.close())
    }
    const [s, got, cl] = [await staged(stage), barrier(), Array<unknown>()]
    const cb = { onText: () => got.resolve(), onBinary: noop, onClose: (e: Error) => cl.push(e) }
    const [pass] = await Promise.all([openPt(s.host.connection, [], cb, { timeoutMs: 5e3 }), go(s)])
    eq(pass.send('{"id":"p1","deviceToken":"device-token","method":"status.ping"}'), true)
    seq(await got.promise, eq([cl.length, s.host.requests.at(-1)], [0, v2]), pass.close())
  })
})
