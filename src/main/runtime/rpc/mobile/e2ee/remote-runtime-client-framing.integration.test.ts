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
import { isRecord } from '#shared/validation/record'
import * as appEnv from '#shared/app-lifecycle/app-environment'
import * as fileReader from '#shared/file-content/node-bounded-file-reader'
import { activateBackendRuntime } from '../../../../backend/core-runtime-activation'
import { BackendCoreProfileShutdown } from '../../../../backend/core-profile-shutdown'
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
const [noop, eq] = [() => {}, (a: unknown, b: unknown) => expect(a).toEqual(b)]
const latchStore = latchMod.remoteRuntimeE2EEV2HostLatchStore
const latch = (h: TestHost) => latchStore().latch(h.connection.hostPublicKeyB64)
const subCb = { onResponse: noop, onError: (_e: Error) => {} }
const sub = (h: TestHost, cb: typeof subCb & { onClose?: () => void } = subCb, ms = 5e3) =>
  subscribeRemoteRuntimeTransport(h.connection, 'test.subscribe', undefined, ms, cb)
const own = (h: TestHost, ms = 5e3) => ownReq(h.connection, 'status.ping', undefined, ms)
const req = (c: ReqConn | SharedConn, ms = 5e3, sig?: AbortSignal) =>
  c instanceof ReqConn
    ? c.request('status.ping', undefined, ms, sig)
    : c.request('status.ping', undefined, ms)
const barrier = () => {
  let release!: () => void
  return { promise: new Promise<void>((r) => (release = r)), release }
}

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
    void Promise.resolve(hooks?.holdUpgrade?.(i)).then(
      () => !s.destroyed && server.handleUpgrade(r, s, h, (w) => server.emit('connection', w, r, i))
    )
  })
  server.on('connection', (ws: WebSocket, _req: unknown, connIndex: number) => {
    if (hooks?.beforeReply) {
      let [out, q] = [0, Promise.resolve()]
      const orig = ws.send.bind(ws)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test send barrier.
      ws.send = ((...a: unknown[]) => {
        const i = out++
        const send = () => void (ws.readyState === ws.OPEN && Reflect.apply(orig, ws, a))
        q = q.then(() => hooks.beforeReply?.(connIndex, i)).then(send)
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
        const parsedHello: unknown = JSON.parse(text)
        const hello: Record<string, unknown> = isRecord(parsedHello) ? parsedHello : {}
        if (hooks?.onHello?.({ connIndex, hello, ws })) {
          return
        }
        // A host from before v2 rejects a hello without a legacy public key; a pre-AES-GCM v2 host rejects `ciphers`.
        if (kind === 'pre-v2' && !hello.publicKeyB64) {
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
        if (
          kind === 'v2-without-aes-gcm' &&
          isRecord(hello.capabilities) &&
          hello.capabilities.ciphers !== undefined
        ) {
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
  const pause = () => (paused.release(), release.promise)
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

  it('probes v2 on first-contact subscriptions and falls back cleanly for older hosts', async () => {
    for (const kind of ['current', 'pre-v2', 'v2-without-token-capabilities'] as const) {
      const [h, done] = [await startHost(kind), barrier()]
      const s = await sub(h, { onResponse: done.release, onError: noop })
      await done.promise
      eq([h.authFramings, s.close()], [[kind === 'current' ? 'v2' : 'legacy'], undefined])
    }
  })

  it.each(['hello', 'ready', 'auth-reply'] as const)('replaces sockets at %s', async (stage) => {
    const promote = async (s: Awaited<ReturnType<typeof staged>>) => {
      await s.paused.promise
      eq(await ping(s.host), 'pong')
      s.release.release()
    }
    const twoV2 = ['status.ping over v2', 'status.ping over v2']
    for (const C of [SharedConn, ReqConn]) {
      const s = await staged(stage)
      const [c, max] = [new C(s.host.connection), stage === 'auth-reply' ? 99 : +(stage > 'h')]
      const resP = req(c)
      await promote(s)
      eq([(await resP).ok, s.host.requests, s.host.conn1Messages() <= max], [true, twoV2, true])
      c.close()
    }
    const [s, got] = [await staged(stage), barrier()]
    const closes: unknown[] = []
    const cb = { onText: got.release, onBinary: noop, onClose: (e: Error) => closes.push(e) }
    const p = openPt(s.host.connection, [], cb, { timeoutMs: 5e3 })
    await promote(s)
    const pass = await p
    eq(pass.send('{"id":"p1","deviceToken":"device-token","method":"status.ping"}'), true)
    await got.promise
    pass.close()
    eq([closes.length, s.host.requests.every((r) => r.endsWith('over v2'))], [0, true])
  })

  it('replaces direct channel, isolates abort/timeout, removes waiters in O(1)', async () => {
    const [h, opens, closes, authed] = [await startHost('current'), { n: 0 }, { n: 0 }, barrier()]
    const e1 = { onTransportOpen: () => ++opens.n, onAuthenticating: () => latch(h), onText: noop }
    const e2 = { onAuthenticated: authed.release, onBinary: noop, onAnswer: noop }
    const onClosed = () => ++closes.n
    const res = openDirect(h.connection, { clientCapabilities: [] })({ ...e1, ...e2, onClosed })
    await authed.promise
    void (res.ok && res.channel.close())
    eq([res.ok, opens.n, closes.n, h.conn1Messages(), h.authFramings], [true, 1, 0, 1, ['v2']])
    let [closed, allClosed] = [0, barrier()]
    const ab = await staged('ready', { onClose: () => ++closed >= 2 && allClosed.release() })
    const [c1, ac1] = [new ReqConn(ab.host.connection), new AbortController()]
    const req1 = req(c1, 5e3, ac1.signal)
    await ab.paused.promise
    ac1.abort(new Error('all cancelled'))
    await expect(req1).rejects.toThrow('all cancelled')
    eq(await ping(ab.host), 'pong')
    ab.release.release()
    await allClosed.promise
    eq([ab.host.openClients(), ab.host.connectionCount(), c1.close()], [0, 2, undefined])
    const [c2P, c2R] = [barrier(), barrier()]
    const hold = (c: number) => (c === 2 ? (c2P.release(), c2R.promise) : 0)
    const mix = await staged('ready', { holdUpgrade: hold })
    const [c2, ac2] = [new ReqConn(mix.host.connection), new AbortController()]
    const [sReq, lReq, aReq] = [req(c2, 80), req(c2), req(c2, 5e3, ac2.signal)]
    await mix.paused.promise
    ac2.abort(new Error('cancelled'))
    await expect(aReq).rejects.toThrow('cancelled')
    latch(mix.host)
    mix.release.release()
    await c2P.promise
    await expect(sReq).rejects.toThrow(/Timed out/)
    c2R.release()
    eq([(await lReq).ok, mix.host.requests, c2.close()], [true, ['status.ping over v2'], undefined])
    for (const n of [10, 100]) {
      const ws = new Set<rw.RemoteRuntimeRequestReadyWaiter>()
      const del = vi.spyOn(ws, 'delete')
      const cs = Array.from({ length: n }, () => new AbortController())
      const exp = cs.map((c) => rw.waitForRemoteRuntimeRequestReady(ws, c.signal))
      const surv = rw.waitForRemoteRuntimeRequestReady(ws)
      ;(n === 100 ? cs.toReversed() : cs).forEach((c) => c.abort(new Error('e')))
      await Promise.allSettled(exp)
      eq([del.mock.calls.length, ws.size], [n, 1])
      rw.resolveRemoteRuntimeRequestReadyWaiters(ws)
      eq([await surv, ws.size], [undefined, 0])
    }
  })

  it('replaces superseded fallback dials and stops retries/status checks on expiry', async () => {
    for (const mode of ['own', 'sub'] as const) {
      const [paused, release] = [barrier(), barrier()]
      const ev: unknown[] = []
      let refV2 = true
      const h = await startHost('current', nacl.box.keyPair(), {
        onHello: ({ connIndex: c, hello, ws }) =>
          c === 1 && refV2 && !hello.publicKeyB64 && ((refV2 = false), ws.close(4001), true),
        beforeReply: (c, o) => (c === 2 && o === 0 ? (paused.release(), release.promise) : 0)
      })
      const cb = { onResponse: noop, onError: (e: Error) => ev.push(e), onClose: () => ev.push(1) }
      const pending = mode === 'own' ? own(h) : sub(h, cb)
      await paused.promise
      latch(h)
      release.release()
      const res = await pending
      void ('close' in res && res.close())
      eq([ev, h.authFramings], [[], ['v2']])
    }
    let [now, hsN, prepN] = [1e3, 0, 0]
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const err = { code: 'runtime_timeout', data: { requestSent: false } }
    const expH = (dt: number): Hooks => ({ onHello: ({ ws }) => ((now += dt), ws.close(4001), 1) })
    for (const kind of ['pre-v2', 'current'] as const) {
      const h = await startHost(kind, nacl.box.keyPair(), expH(60))
      void (kind === 'current' && latch(h))
      const p = kind === 'pre-v2' ? sub(h, undefined, 50) : own(h, 50)
      await expect(p).rejects.toMatchObject(err)
      eq(h.connectionCount(), 1)
    }
    const origHs = framing.createRemoteRuntimeClientHandshake
    const hsSpy = vi.spyOn(framing, 'createRemoteRuntimeClientHandshake')
    hsSpy.mockImplementation((k, o) => ((now += ++hsN === 2 ? 60 : 0), origHs(k, o)))
    const [pt, ptCb] = [await staged('ready'), { onText: noop, onBinary: noop, onClose: noop }]
    const ptP = openPt(pt.host.connection, [], ptCb, { timeoutMs: 50 })
    await pt.paused.promise
    latch(pt.host)
    pt.release.release()
    await expect(ptP).rejects.toMatchObject(err)
    eq([pt.host.connectionCount(), hsSpy.mockRestore()], [1, undefined])
    const ownH = await startHost('current', nacl.box.keyPair(), expH(49.6))
    latch(ownH)
    const origPrep = reqPrep.prepareRuntimeSocketRequest
    const pSpy = vi.spyOn(reqPrep, 'prepareRuntimeSocketRequest')
    pSpy.mockImplementation((...a) => ((now += ++prepN === 2 ? 0.5 : 0), origPrep(...a)))
    await expect(own(ownH, 50)).rejects.toMatchObject(err)
    eq(ownH.connectionCount(), 1)
  })

  it('persists latch lock-free, supports legacy JSON, guards errors, wires routers/backend', async () => {
    const file = join(userDataPath, latchMod.REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME)
    const dir = join(userDataPath, 'remote-runtime-e2ee-v2-hosts')
    const mk = latchMod.createNodeE2EEV2HostLatchStore
    const has = (k: string) => mk(file).isLatched(k)
    const mod = 'src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts'
    const url = pathToFileURL(resolve(mod)).href
    const code = (p: string, ms: number) =>
      `import { configureRemoteRuntimeE2EEV2HostLatch as c, remoteRuntimeE2EEV2HostLatchStore as g } from ${JSON.stringify(url)};c(${JSON.stringify(userDataPath)});const s=g();for(let i=0;i<15;i++)s.latch(${JSON.stringify(p)}+i);if(${ms}){await new Promise((r)=>setTimeout(r,${ms}));s.latch(${JSON.stringify(p)}+'paused')}`
    const [exec, ac] = [promisify(execFile), new AbortController()]
    const opt = { timeout: 15_000, signal: ac.signal }
    const run = (p: string, ms: number) =>
      exec(process.execPath, ['--import', 'tsx', '-e', code(p, ms)], opt)
    try {
      await Promise.all([run('procA-', 50), run('procB-', 0)])
    } finally {
      ac.abort()
    }
    const fresh = mk(file)
    const ks = [...Array(15).keys()]
    const both = ks.every((i) => fresh.isLatched(`procA-${i}`) && fresh.isLatched(`procB-${i}`))
    eq([both, fresh.isLatched('procA-paused')], [true, true])
    const rd = vi.spyOn(fs, 'readdirSync')
    const legR = vi.spyOn(fileReader, 'readNodeFileSyncWithinLimit')
    const wt = vi.spyOn(Atomics, 'wait')
    await fresh.hydrate()
    const warm = [rd.mock.calls.length, legR.mock.calls.length]
    mk(file).latch('procC-0')
    await vi.waitFor(() => eq(has('procC-0'), true))
    ;[rd, legR].forEach((s) => s.mockClear())
    await fresh.hydrate()
    eq([warm, rd.mock.calls.length, legR.mock.calls.length], [[0, 0], 1, 0])
    eq([fresh.isLatched('procC-0'), wt.mock.calls.length], [true, 0])
    ;[rd, legR, wt].forEach((s) => s.mockRestore())
    writeFileSync(file, '{"version":1,"hosts":["legacy-C"]}')
    const leg = mk(file)
    await leg.hydrate()
    eq(leg.isLatched('legacy-C'), true)
    leg.unlatch('legacy-C')
    await vi.waitFor(() => eq(has('legacy-C'), false))
    mk(file).latch('legacy-C')
    await vi.waitFor(() => eq(has('legacy-C'), true))
    const legDisk = JSON.parse(readFileSync(file, 'utf8')).hosts
    eq([legDisk, fs.readdirSync(dir).some((n) => n.endsWith('.off'))], [['legacy-C'], false])
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop)
    const die = (e: unknown): never => {
      throw e
    }
    const eacc = Object.assign(new Error('EACCES'), { code: 'EACCES' })
    const s1 = vi.spyOn(fs, 'statSync').mockImplementationOnce(() => die(eacc))
    const s2 = vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => die(eacc))
    const es = mk(file)
    for (const step of [1, 2, 3]) {
      await es.hydrate()
      eq(es.isLatched('procC-0'), step === 3)
    }
    eq(warn.mock.calls.length >= 2, true)
    ;[s1, s2, warn].forEach((s) => s.mockRestore())
    const key = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
    const unh: unknown[] = []
    const errs: string[] = []
    const onU = (e: unknown) => unh.push(e)
    process.on('unhandledRejection', onU)
    cleanups.push(() => void process.off('unhandledRejection', onU))
    const mkHs = framing.createRemoteRuntimeClientHandshake
    const [push, send] = [(e: Error) => errs.push(e.message), () => die(new Error('boom'))]
    const b = { sealAuth: async () => 'a', isSettled: () => false, send }
    const r1 = { ...b, handshake: mkHs(key), serializedStatusRequest: null, requestId: 'r1' }
    const r2 = { statusRequestId: null, sendRequestedRpc: noop, refreshTimeout: noop }
    const rr = new ReqRouter({ ...r1, ...r2, finishError: push, finishResponse: noop })
    rr.handleFrame('{"type":"e2ee_ready"}')
    const s0 = { ...b, handshake: mkHs(key), serializedRequest: '{}', requestId: 's1', fail: push }
    const sr = new SubRouter({ ...s0, onAuthenticated: noop, callbacks: { onResponse: noop } })
    sr.handleFrame(Buffer.from('{"type":"e2ee_ready"}'), false)
    await vi.waitFor(() => eq(errs.length + unh.length, 2))
    eq([unh.length, errs], [0, ['boom', 'boom']])
    writeFileSync(file, JSON.stringify({ version: 1, hosts: [key] }))
    latchMod.configureRemoteRuntimeE2EEV2HostLatch(null)
    const prev = appEnv.hasAppEnvironment() ? appEnv.getAppEnvironment() : null
    let closeObs = async () => {}
    cleanups.push(() => closeObs())
    cleanups.push(() => void (prev && appEnv.setAppEnvironment(prev)))
    const gp = (n: string) => (n === 'userData' ? userDataPath : tmpdir())
    const e1 = { getPath: gp, getAppPath: () => '.', getVersion: () => '0' }
    const e2 = { isPackaged: () => false, onWillQuit: noop, exit: noop, getAppMetrics: () => [] }
    appEnv.setAppEnvironment({ ...e1, ...e2 })
    const stop = () => Promise.reject(new Error('stop'))
    const h1 = { userDataPath, supervised: false, options: {}, runQuitHandlers: noop }
    const h2 = { prepareCliLauncher: async () => {}, prepareSecrets: stop }
    const sd = new BackendCoreProfileShutdown()
    const act = activateBackendRuntime({ ...h1, ...h2 }, noop, sd, (c) => (closeObs = c))
    await expect(act).rejects.toThrow('stop')
    eq([latchStore().isLatched(key), mkHs(key).framing], [true, 'v2'])
  })

  it('keeps genuine downgrade attacks strictly blocked', async () => {
    const kp = nacl.box.keyPair()
    const pub = Buffer.from(kp.publicKey).toString('base64')
    latchStore().latch(pub)
    const downH: Hooks = { onHello: ({ ws }) => (ws.send('{"type":"e2ee_ready"}'), 1) }
    const down = await startHost('current', kp, downH)
    await expect(ping(down)).rejects.toThrow()
    eq([down.connectionCount(), down.requests], [1, []])
    const fake: Hooks = { onHello: ({ hello, ws }) => !hello.publicKeyB64 && (ws.close(4001), 1) }
    const ref = await startHost('current', kp, fake)
    await expect(ping(ref)).rejects.toThrow(/E2EE v2/)
    await expect(sub(ref)).rejects.toThrow()
    const subs = ref.requests.filter((r) => r.startsWith('test.subscribe'))
    eq(subs, [])
    const err = remoteRuntimeReadyError('downgrade_refused')!
    vi.spyOn(latchStore(), 'isLatched').mockReturnValue(null)
    const rnd = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
    const h = framing.createRemoteRuntimeClientHandshake(rnd)
    expect(() => h.helloText()).toThrow(/latched to E2EE v2/)
    const chk = framing.createRemoteRuntimeClientHandshake(pub, { latchedHostCheck: true })
    const got = [chk.v2Refusal(err), h.acceptReadyText('{"type":"e2ee_ready"}'), h.v2Refusal(err)]
    eq(got, [null, 'downgrade_refused', null])
  })
})
