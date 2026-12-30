import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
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
import * as appEnv from '#shared/app-lifecycle/app-environment'
import * as fileReader from '#shared/file-content/node-bounded-file-reader'
import { activateBackendRuntime } from '../../../../backend/core-runtime-activation'
import { BackendCoreProfileShutdown as Shutdown } from '../../../../backend/core-profile-shutdown'
import * as latchMod from '#shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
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
  conn1Messages: () => number
  connectionCount: () => number
  openClients: () => number
  rejectedCiphersHellos: () => number
  close: () => Promise<void>
}
type Hooks = {
  holdUpgrade?: (c: number) => unknown
  beforeReply?: (c: number, out: number) => unknown
  onHello?: (a: { connIndex: number; hello: Record<string, unknown>; ws: WebSocket }) => unknown
  onClose?: (c: number) => void
}
const [noop, barrier] = [() => {}, () => Promise.withResolvers<void>()]
const [eq, seq] = [(a: unknown, b: unknown) => expect(a).toEqual(b), (...a: unknown[]) => void a]
const latchStore = latchMod.remoteRuntimeE2EEV2HostLatchStore
const mkHs = framing.createRemoteRuntimeClientHandshake
const latch = (h: TestHost) => latchStore().latch(h.connection.hostPublicKeyB64)
const fail = (p: unknown, re?: string | RegExp) => expect(p).rejects.toThrow(re)
const subCb = { onResponse: noop, onError: (_e: Error) => {} }
const sub = (h: TestHost, cb: typeof subCb & { onClose?: () => void } = subCb, ms = 5e3) =>
  subscribeRemoteRuntimeTransport(h.connection, 'test.subscribe', undefined, ms, cb)
const own = (h: TestHost, ms = 5e3) => ownReq(h.connection, 'status.ping', undefined, ms)
const b64Key = () => Buffer.from(nacl.box.keyPair().publicKey).toString('base64')

const openHosts: TestHost[] = []
let userDataPath = ''
const cleanups: (() => Promise<void> | void)[] = []

async function startHost(kind: HostKind, keyPair = nacl.box.keyPair(), hooks?: Hooks) {
  const publicKeyB64 = Buffer.from(keyPair.publicKey).toString('base64')
  const token =
    kind === 'v2-without-token-capabilities'
      ? TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES
      : 'device-token'
  const authFramings: TestHost['authFramings'] = []
  const capabilities: unknown[] = []
  const requests: string[] = []
  let [conn1Messages, connectionCount, rejectedCiphersHellos] = [0, 0, 0]
  const hostCapabilities =
    kind === 'current'
      ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY, E2EE_V2_AES256GCM_RUNTIME_CAPABILITY]
      : kind === 'v2-without-aes-gcm'
        ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
        : []
  const [httpServer, server] = [createServer(), new WebSocketServer({ noServer: true })]
  httpServer.on('upgrade', (r, s, h) => {
    const i = ++connectionCount
    const up = () =>
      !s.destroyed && server.handleUpgrade(r, s, h, (w) => server.emit('connection', w, r, i))
    void Promise.resolve(hooks?.holdUpgrade?.(i)).then(up)
  })
  server.on('connection', (ws: WebSocket, _req: unknown, connIndex: number) => {
    if (hooks?.beforeReply) {
      let [out, q, orig] = [0, Promise.resolve(), ws.send.bind(ws)]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test send barrier.
      ws.send = ((...a: unknown[]) => {
        const i = out++
        const fn = () => void (ws.readyState === ws.OPEN && Reflect.apply(orig, ws, a))
        q = q.then(() => hooks.beforeReply?.(connIndex, i)).then(fn)
      }) as WebSocket['send']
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
    conn1Messages: () => conn1Messages,
    connectionCount: () => connectionCount,
    openClients: () => server.clients.size,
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
  const [paused, release] = [barrier(), barrier()]
  const pause = () => (paused.resolve(), release.promise)
  const h: Hooks =
    stage === 'hello'
      ? { ...extra, holdUpgrade: (c) => (c === 1 ? pause() : extra?.holdUpgrade?.(c)) }
      : { ...extra, beforeReply: (c, o) => (c === 1 && o === +(stage < 'h') ? pause() : 0) }
  return startHost('current', nacl.box.keyPair(), h).then((host) => ({ host, paused, release }))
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
  latchMod.configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(cleanups.splice(0).map((fn) => fn()))
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  await latchStore().flush(true)
  latchMod.configureRemoteRuntimeE2EEV2HostLatch(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('remote runtime client E2EE framing', () => {
  it('falls back to legacy for a host from before v2 without failing the request', async () => {
    const host = await startHost('pre-v2')

    await expect(ping(host)).resolves.toBe('pong')
    await expect(ping(host)).resolves.toBe('pong')

    expect(host.authFramings).toEqual(['legacy', 'legacy'])
    expect(host.capabilities[0]).toContain('test.capability.v1')
    expect(
      framing.createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64).framing
    ).toBe('legacy')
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

  it('probes v2 on first-contact subscriptions and keeps genuine downgrades blocked', async () => {
    for (const k of ['current', 'pre-v2', 'v2-without-token-capabilities'] as const) {
      const [h, d] = [await startHost(k), barrier()]
      const s = await sub(h, { onResponse: d.resolve, onError: noop })
      seq(await d.promise, eq(h.authFramings, [k === 'current' ? 'v2' : 'legacy']), s.close())
    }
    const kp = nacl.box.keyPair()
    const pub = Buffer.from(kp.publicKey).toString('base64')
    const dH: Hooks = { onHello: ({ ws }) => (ws.send('{"type":"e2ee_ready"}'), 1) }
    const rH: Hooks = { onHello: ({ hello, ws }) => !hello.publicKeyB64 && (ws.close(4001), 1) }
    latchStore().latch(pub)
    const [down, ref] = [await startHost('current', kp, dH), await startHost('current', kp, rH)]
    seq(await fail(ping(down)), eq([down.connectionCount(), down.requests], [1, []]))
    seq(await fail(ping(ref), /E2EE v2/), await fail(sub(ref)))
    const err = remoteRuntimeReadyError('downgrade_refused')!
    vi.spyOn(latchStore(), 'isLatched').mockReturnValue(null)
    const [h, chk] = [mkHs(b64Key()), mkHs(pub, { latchedHostCheck: true })]
    expect(() => h.helloText()).toThrow(/latched to E2EE v2/)
    const subR = ref.requests.some((r) => r.startsWith('test.subscribe'))
    const rdy = h.acceptReadyText('{"type":"e2ee_ready"}')
    eq([subR, chk.v2Refusal(err), rdy, h.v2Refusal(err)], [false, null, 'downgrade_refused', null])
  })

  it.each(['hello', 'ready', 'auth-reply'] as const)('replaces sockets at %s', async (stage) => {
    const go = async (s: Awaited<ReturnType<typeof staged>>) =>
      seq(await s.paused.promise, eq(await ping(s.host), 'pong'), s.release.resolve())
    const v2 = 'status.ping over v2'
    for (const C of [SharedConn, ReqConn]) {
      const [s, max] = [await staged(stage), stage === 'auth-reply' ? 99 : +(stage > 'h')]
      const c = new C(s.host.connection)
      const [p] = [c.request('status.ping', undefined, 5e3), await go(s)]
      eq([(await p).ok, s.host.requests, s.host.conn1Messages() <= max], [true, [v2, v2], true])
      c.close()
    }
    const [s, got, cl] = [await staged(stage), barrier(), Array<unknown>()]
    const cb = { onText: () => got.resolve(), onBinary: noop, onClose: (e: Error) => cl.push(e) }
    const [p] = [openPt(s.host.connection, [], cb, { timeoutMs: 5e3 }), await go(s)]
    const pass = await p
    eq(pass.send('{"id":"p1","deviceToken":"device-token","method":"status.ping"}'), true)
    seq(await got.promise, eq([cl.length, s.host.requests.at(-1)], [0, v2]), pass.close())
  })

  it('replaces direct channel, isolates abort/timeout, removes waiters in O(1)', async () => {
    let [o, cl, closed] = [0, 0, 0]
    const [h, ok, allClosed] = [await startHost('current'), barrier(), barrier()]
    const d1 = { onTransportOpen: () => ++o, onAuthenticating: () => latch(h), onText: noop }
    const d2 = { ...d1, onAuthenticated: ok.resolve, onBinary: noop, onAnswer: noop }
    const d3 = { ...d2, onClosed: () => ++cl }
    const res = openDirect(h.connection, { clientCapabilities: [] })(d3)
    seq(await ok.promise, res.ok && res.channel.close())
    eq([res.ok, o, cl, h.conn1Messages(), h.authFramings], [true, 1, 0, 1, ['v2']])
    const ab = await staged('ready', { onClose: () => ++closed >= 2 && allClosed.resolve() })
    const [c1, ac1] = [new ReqConn(ab.host.connection), new AbortController()]
    const [r1] = [c1.request('status.ping', undefined, 5e3, ac1.signal), await ab.paused.promise]
    seq(ac1.abort(new Error('all cancelled')), await fail(r1, 'all cancelled'))
    seq(eq(await ping(ab.host), 'pong'), ab.release.resolve(), await allClosed.promise)
    eq([ab.host.openClients(), ab.host.connectionCount(), c1.close()], [0, 2, undefined])
    const [p2, r2] = [barrier(), barrier()]
    const mix = await staged('ready', { holdUpgrade: (c) => c === 2 && (p2.resolve(), r2.promise) })
    const [c2, ac2] = [new ReqConn(mix.host.connection), new AbortController()]
    const rq = (ms = 5e3, s?: AbortSignal) => c2.request('status.ping', undefined, ms, s)
    const [sR, lR, aR] = [rq(80), rq(), rq(5e3, ac2.signal)]
    seq(await mix.paused.promise, ac2.abort(new Error('cancelled')), await fail(aR, 'cancelled'))
    seq(latch(mix.host), mix.release.resolve(), await p2.promise, await fail(sR, /Timed out/))
    r2.resolve()
    eq([(await lR).ok, mix.host.requests, c2.close()], [true, ['status.ping over v2'], undefined])
    for (const n of [10, 100]) {
      const ws = new Set<rw.RemoteRuntimeRequestReadyWaiter>()
      const [del, cs] = [vi.spyOn(ws, 'delete'), [...Array(n)].map(() => new AbortController())]
      const exp = cs.map((c) => rw.waitForRemoteRuntimeRequestReady(ws, c.signal))
      const surv = rw.waitForRemoteRuntimeRequestReady(ws)
      ;(n === 100 ? cs.toReversed() : cs).forEach((c) => c.abort(new Error('e')))
      seq(await Promise.allSettled(exp), eq([del.mock.calls.length, ws.size], [n, 1]))
      seq(rw.resolveRemoteRuntimeRequestReadyWaiters(ws), eq([await surv, ws.size], [undefined, 0]))
    }
  })

  it('replaces superseded fallback dials and stops retries/status checks on expiry', async () => {
    for (const mode of ['own', 'sub'] as const) {
      const [paused, release, ev] = [barrier(), barrier(), Array<unknown>()]
      let refV2 = true
      const h = await startHost('current', nacl.box.keyPair(), {
        onHello: ({ connIndex: c, hello, ws }) =>
          c === 1 && refV2 && !hello.publicKeyB64 && ((refV2 = false), ws.close(4001), true),
        beforeReply: (c, o) => (c === 2 && o === 0 ? (paused.resolve(), release.promise) : 0)
      })
      const cb = { onResponse: noop, onError: (e: Error) => ev.push(e), onClose: () => ev.push(1) }
      const [p] = [mode === 'own' ? own(h) : sub(h, cb), await paused.promise]
      const res = (seq(latch(h), release.resolve()), await p)
      seq('close' in res && res.close(), eq([ev, h.authFramings], [[], ['v2']]))
    }
    let [now, hsN, prepN] = [1e3, 0, 0]
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const expH = (dt: number): Hooks => ({ onHello: ({ ws }) => ((now += dt), ws.close(4001), 1) })
    const err = { code: 'runtime_timeout', data: { requestSent: false } }
    const tOut = (p: unknown) => expect(p).rejects.toMatchObject(err)
    for (const k of ['pre-v2', 'current'] as const) {
      const h = await startHost(k, nacl.box.keyPair(), expH(60))
      const p = k === 'pre-v2' ? sub(h, undefined, 50) : (latch(h), own(h, 50))
      seq(await tOut(p), eq(h.connectionCount(), 1))
    }
    const hsSpy = vi.spyOn(framing, 'createRemoteRuntimeClientHandshake')
    hsSpy.mockImplementation((k, o) => ((now += ++hsN === 2 ? 60 : 0), mkHs(k, o)))
    const [pt, ptCb] = [await staged('ready'), { onText: noop, onBinary: noop, onClose: noop }]
    const [ptP] = [openPt(pt.host.connection, [], ptCb, { timeoutMs: 50 }), await pt.paused.promise]
    seq(latch(pt.host), pt.release.resolve(), await tOut(ptP), eq(pt.host.connectionCount(), 1))
    const ownH = (hsSpy.mockRestore(), await startHost('current', nacl.box.keyPair(), expH(49.6)))
    const origPrep = (latch(ownH), reqPrep.prepareRuntimeSocketRequest)
    const pSpy = vi.spyOn(reqPrep, 'prepareRuntimeSocketRequest')
    pSpy.mockImplementation((...a) => ((now += ++prepN === 2 ? 0.5 : 0), origPrep(...a)))
    seq(await tOut(own(ownH, 50)), eq(ownH.connectionCount(), 1))
  })

  it('persists latch, caches independently, bounds cap, retries errors, routers/backend', async () => {
    const file = join(userDataPath, latchMod.REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME)
    const dir = file.slice(0, -5)
    type S = latchMod.NodeE2EEV2HostLatchStore
    const reg = (s: S) => (cleanups.push(() => s.flush(true)), s)
    const mk = (p = file) => reg(latchMod.createNodeE2EEV2HostLatchStore(p))
    const has = (k: string, p = file) => mk(p).isLatched(k)
    const fN = (d: string, x = '.v2') => fs.readdirSync(d).filter((n) => n.endsWith(x)).length
    const op = (s: S, k: string, u?: 1) => (u ? s.unlatch(k) : s.latch(k), s.flush())
    const eC = (c: string) => Object.assign(new Error(c), { code: c })
    const rej = (k: 'open' | 'unlink') =>
      vi.spyOn(fs.promises, k).mockRejectedValueOnce(eC('EBUSY'))
    const die = (e: unknown): never => {
      throw e
    }
    const mod = resolve('src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts')
    const code = (p: string, ms: number) =>
      `import { configureRemoteRuntimeE2EEV2HostLatch as c, remoteRuntimeE2EEV2HostLatchStore as g } from ${JSON.stringify(pathToFileURL(mod).href)};c(${JSON.stringify(userDataPath)});const s=g();for(let i=0;i<15;i++)s.latch(${JSON.stringify(p)}+i);if(${ms}){await new Promise((r)=>setTimeout(r,${ms}));s.latch(${JSON.stringify(p)}+'paused')}await s.flush()`
    const [exec, ac] = [promisify(execFile), new AbortController()]
    const opt = { timeout: 15e3, signal: ac.signal }
    const run = (p: string, ms: number) =>
      exec(process.execPath, ['--import', 'tsx', '-e', code(p, ms)], opt)
    const ps = [run('procA-', 50), run('procB-', 0)]
    await Promise.all(ps).finally(() => (ac.abort(), Promise.allSettled(ps)))
    const [fresh, ks] = [mk(), [...Array(15).keys()]]
    const ok2 = ks.every((i) => fresh.isLatched(`procA-${i}`) && fresh.isLatched(`procB-${i}`))
    eq([ok2, fresh.isLatched('procA-paused')], [true, true])
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop)
    const cor = (writeFileSync(file, '{bad-json'), mk())
    seq(await cor.hydrate(), eq(cor.isLatched('procA-0'), true))
    const leg = (writeFileSync(file, '{"version":1,"hosts":["legacy-C"]}'), mk())
    const [rd, st] = (await leg.hydrate(), [vi.spyOn(fs, 'readdirSync'), vi.spyOn(fs, 'statSync')])
    const lr = vi.spyOn(fileReader, 'readNodeFileSyncWithinLimit')
    const wt = vi.spyOn(Atomics, 'wait')
    const cn = (s: { mock: { calls: unknown[] } }) => s.mock.calls.length
    const clr = () => [rd, lr, st].forEach((s) => s.mockClear())
    const hyd = async () => (clr(), await leg.hydrate(), [cn(rd), cn(lr)])
    const [warm, w] = [await hyd(), mk()]
    seq(await op(w, 'procC-0'), eq([...(await hyd()), leg.isLatched('procC-0')], [1, 0, true]))
    seq(await op(w, 'procC-0', 1), eq([...(await hyd()), leg.isLatched('procC-0')], [1, 0, false]))
    writeFileSync(file, '{"version":1,"hosts":["legacy-C","legacy-D"]}')
    eq([warm, ...(await hyd()), leg.isLatched('legacy-D')], [[0, 0], 0, 1, true])
    seq(clr(), leg.latch('mut-k'), leg.unlatch('mut-k'))
    eq([[st, rd, lr, wt].map(cn), await leg.flush()], [[0, 0, 0, 0], undefined])
    ;[rd, lr, st, wt].forEach((s) => s.mockRestore())
    const b4 = (await op(leg, 'legacy-C', 1), has('legacy-C'))
    const legJ = (await op(mk(), 'legacy-C'), JSON.parse(readFileSync(file, 'utf8')).hosts)
    eq([b4, has('legacy-C'), legJ, fN(dir, '.off')], [false, true, ['legacy-C', 'legacy-D'], 0])
    const [cf, cDir] = [join(userDataPath, 'cap.json'), join(userDataPath, 'cap')]
    const sd0 = mk(cf)
    ;[...Array(511)].forEach((_, i) => sd0.latch(`h-${i}`))
    await sd0.flush()
    await Promise.all([op(mk(cf), 'h-511'), op(mk(cf), 'h-512')])
    const capS = mk(cf)
    eq([fN(cDir), capS.isLatched('h-0'), capS.isLatched('h-512')], [513, true, true])
    seq(rej('open'), await op(capS, 'h-513'), eq(fN(cDir), 513))
    await vi.waitFor(() => eq([has('h-513', cf), fN(cDir) <= 512], [true, true]))
    seq(await op(w, 'retry-u'), rej('unlink'), await op(w, 'retry-u', 1))
    eq([w.isLatched('retry-u'), has('retry-u')], [false, true])
    await vi.waitFor(() => eq(has('retry-u'), false))
    const [eacc, origStat, es] = [eC('EACCES'), fs.statSync, mk()]
    const stFn = (...a: Parameters<typeof fs.statSync>) =>
      String(a[0]) === dir ? (s1.mockRestore(), die(eacc)) : Reflect.apply(origStat, fs, a)
    const s1 = vi.spyOn(fs, 'statSync').mockImplementation(stFn)
    const s2 = vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => die(eacc))
    for (const stp of [1, 2, 3]) {
      seq(await es.hydrate(), eq(es.isLatched('procA-0'), stp === 3))
    }
    seq(eq(cn(warn) >= 3, true), s2.mockRestore(), warn.mockRestore())
    const [key, u, errs, f] = [b64Key(), Array<unknown>(), Array<string>(), '{"type":"e2ee_ready"}']
    const onU = (e: unknown) => u.push(e)
    process.on('unhandledRejection', onU)
    cleanups.push(() => void process.off('unhandledRejection', onU))
    const [push, send] = [(e: Error) => errs.push(e.message), () => die(new Error('boom'))]
    const b = { sealAuth: async () => 'a', isSettled: () => false, send, handshake: mkHs(key) }
    const r1 = { ...b, serializedStatusRequest: null, requestId: 'r1', statusRequestId: null }
    const r2 = { ...r1, sendRequestedRpc: noop, refreshTimeout: noop, finishError: push }
    new ReqRouter({ ...r2, finishResponse: noop }).handleFrame(f)
    const s0 = { ...b, serializedRequest: '{}', requestId: 's1', fail: push, onAuthenticated: noop }
    new SubRouter({ ...s0, callbacks: { onResponse: noop } }).handleFrame(Buffer.from(f), false)
    await vi.waitFor(() => eq([u.length, errs], [0, ['boom', 'boom']]))
    const cfg = latchMod.configureRemoteRuntimeE2EEV2HostLatch
    seq(writeFileSync(file, JSON.stringify({ version: 1, hosts: [key] })), cfg(null))
    const prev = appEnv.hasAppEnvironment() ? appEnv.getAppEnvironment() : null
    let closeObs = async () => {}
    cleanups.push(() => closeObs().finally(() => void (prev && appEnv.setAppEnvironment(prev))))
    const gp = (n: string) => (n === 'userData' ? userDataPath : tmpdir())
    const e1 = { getPath: gp, getAppPath: () => '.', getVersion: () => '0', onWillQuit: noop }
    const e2 = { isPackaged: () => false, exit: noop, getAppMetrics: () => [] }
    appEnv.setAppEnvironment({ ...e1, ...e2 })
    const stop = () => Promise.reject(new Error('stop'))
    const h1 = { userDataPath, supervised: false, options: {}, runQuitHandlers: noop }
    const h2 = { ...h1, prepareCliLauncher: async () => {}, prepareSecrets: stop }
    const act = activateBackendRuntime(h2, noop, new Shutdown(), (c) => (closeObs = c))
    seq(await fail(act, 'stop'), eq([latchStore().isLatched(key), mkHs(key).framing], [true, 'v2']))
  })
})
