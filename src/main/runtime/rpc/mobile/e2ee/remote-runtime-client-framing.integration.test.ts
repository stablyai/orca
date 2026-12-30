import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E2EEChannel } from './e2ee-channel'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { sendRemoteRuntimeRequestOnOwnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { directRuntimeChannelOpener } from '#shared/remote-runtime/control/remote-runtime-direct-authenticated-channel'
import { RemoteRuntimeRequestConnection } from '#shared/remote-runtime/requests/remote-runtime-request-connection'
import { openRemoteRuntimePassthroughSocket } from '#shared/remote-runtime/remote-runtime-passthrough-socket'
import { createRemoteRuntimeClientHandshake } from '../../../../../shared/remote-runtime/remote-runtime-client-framing'
import { remoteRuntimeReadyError } from '#shared/remote-runtime/requests/remote-runtime-request-frames'
import { isRecord } from '#shared/validation/record'
import * as appEnv from '#shared/app-lifecycle/app-environment'
import * as boundedFileReader from '#shared/file-content/node-bounded-file-reader'
import { activateBackendRuntime } from '../../../../backend/core-runtime-activation'
import { BackendCoreProfileShutdown } from '../../../../backend/core-profile-shutdown'
import {
  configureRemoteRuntimeE2EEV2HostLatch as configureLatch,
  createNodeE2EEV2HostLatchStore,
  REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME,
  remoteRuntimeE2EEV2HostLatchStore as latchStore
} from '../../../../../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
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

const noop = () => {}
const latchHost = (h: TestHost) => latchStore().latch(h.connection.hostPublicKeyB64)
const subHost = (
  h: TestHost,
  cb: { onResponse: () => void; onError: (e: Error) => void; onClose?: () => void } = {
    onResponse: noop,
    onError: noop
  },
  ms = 5e3
) => subscribeRemoteRuntimeTransport(h.connection, 'test.subscribe', undefined, ms, cb)
const ownReq = (h: TestHost, ms = 5e3) =>
  sendRemoteRuntimeRequestOnOwnSocket(h.connection, 'status.ping', undefined, ms)
const barrier = () => {
  let release!: () => void
  return { promise: new Promise<void>((r) => (release = r)), release }
}

const openHosts: TestHost[] = []
let userDataPath = ''

type HostHooks = {
  holdUpgrade?: (c: number) => unknown
  beforeReply?: (c: number, out: number) => unknown
  onHello?: (a: {
    connIndex: number
    hello: Record<string, unknown>
    ws: WebSocket
  }) => boolean | void
  onClose?: (c: number) => void
}
async function startHost(
  kind: HostKind,
  keyPair = nacl.box.keyPair(),
  hooks?: HostHooks
): Promise<TestHost> {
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
  const httpServer = createServer()
  const server = new WebSocketServer({ noServer: true })
  httpServer.on('upgrade', (req, sock, head) => {
    const idx = ++connectionCount
    void Promise.resolve(hooks?.holdUpgrade?.(idx)).then(() => {
      if (!sock.destroyed) {
        server.handleUpgrade(req, sock, head, (ws) => server.emit('connection', ws, req, idx))
      }
    })
  })
  server.on('connection', (ws: WebSocket, _req: unknown, connIndex: number) => {
    if (hooks?.beforeReply) {
      let [out, chain] = [0, Promise.resolve()]
      const orig = ws.send.bind(ws)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wraps ws.send preserving overload signature for test barriers.
      ws.send = ((...args: unknown[]) => {
        const i = out++
        chain = chain.then(async () => {
          await hooks.beforeReply?.(connIndex, i)
          if (ws.readyState === ws.OPEN) {
            Reflect.apply(orig, ws, args)
          }
        })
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
    ws.on('close', () => {
      server.clients.delete(ws)
      hooks?.onClose?.(connIndex)
    })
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

function startStagedHost(stage: 'hello' | 'ready' | 'auth-reply', extra?: HostHooks) {
  const [paused, release] = [barrier(), barrier()]
  const pause = () => (paused.release(), release.promise)
  return startHost('current', nacl.box.keyPair(), {
    ...extra,
    holdUpgrade: stage === 'hello' ? (c) => (c === 1 ? pause() : undefined) : extra?.holdUpgrade,
    beforeReply:
      stage === 'hello'
        ? undefined
        : (c, o) => (c === 1 && o === (stage === 'ready' ? 0 : 1) ? pause() : undefined)
  }).then((host) => ({ host, paused, release }))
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
  configureLatch(userDataPath)
})

afterEach(async () => {
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  configureLatch(null)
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

  it('probes v2 on first-contact subscriptions and falls back cleanly for older hosts', async () => {
    for (const kind of ['current', 'pre-v2', 'v2-without-token-capabilities'] as const) {
      const host = await startHost(kind)
      const done = barrier()
      const sub = await subHost(host, { onResponse: done.release, onError: noop })
      await done.promise
      sub.close()
      expect(host.authFramings).toEqual([kind === 'current' ? 'v2' : 'legacy'])
    }
  })

  it.each(['hello', 'ready', 'auth-reply'] as const)(
    'replaces superseded legacy shared-control, request-connection, and passthrough sockets at %s stage',
    async (stage) => {
      const promote = async (s: Awaited<ReturnType<typeof startStagedHost>>) => {
        await s.paused.promise
        await expect(ping(s.host)).resolves.toBe('pong')
        s.release.release()
      }
      for (const Ctor of [RemoteRuntimeSharedControlConnection, RemoteRuntimeRequestConnection]) {
        const s = await startStagedHost(stage)
        const c = new Ctor(s.host.connection)
        const r = c.request('status.ping', undefined, 5e3)
        await promote(s)
        expect([(await r).ok, s.host.requests]).toEqual([
          true,
          ['status.ping over v2', 'status.ping over v2']
        ])
        c.close()
        if (stage !== 'auth-reply') {
          expect(s.host.conn1Messages()).toBeLessThanOrEqual(stage === 'hello' ? 0 : 1)
        }
      }
      const s = await startStagedHost(stage)
      const closes: unknown[] = []
      const got = barrier()
      const p = openRemoteRuntimePassthroughSocket(
        s.host.connection,
        [],
        { onText: got.release, onBinary: noop, onClose: (e) => closes.push(e) },
        { timeoutMs: 5e3 }
      )
      await promote(s)
      const pass = await p
      expect(pass.send('{"id":"p1","deviceToken":"device-token","method":"status.ping"}')).toBe(
        true
      )
      await got.promise
      pass.close()
      expect([closes.length, s.host.requests.every((r) => r.endsWith('over v2'))]).toEqual([
        0,
        true
      ])
    }
  )

  it('replaces direct channel at sealAuth and handles cached request abort/timeout races', async () => {
    const h = await startHost('current')
    const [opens, closes, authed] = [{ n: 0 }, { n: 0 }, barrier()]
    const opened = directRuntimeChannelOpener(h.connection, { clientCapabilities: [] })({
      onTransportOpen: () => (opens.n += 1),
      onAuthenticating: () => latchHost(h),
      onAuthenticated: authed.release,
      onText: noop,
      onBinary: noop,
      onAnswer: noop,
      onClosed: () => (closes.n += 1)
    })
    expect(opened.ok).toBe(true)
    await authed.promise
    if (opened.ok) {
      opened.channel.close()
    }
    expect([opens.n, closes.n, h.conn1Messages(), h.authFramings]).toEqual([1, 0, 1, ['v2']])

    let closedConns = 0
    const allClosed = barrier()
    const ab = await startStagedHost('ready', {
      onClose: () => (++closedConns >= 2 ? allClosed.release() : undefined)
    })
    const abortConn = new RemoteRuntimeRequestConnection(ab.host.connection)
    const ac = new AbortController()
    const req = abortConn.request('status.ping', undefined, 5_000, ac.signal)
    await ab.paused.promise
    ac.abort(new Error('all cancelled'))
    await expect(req).rejects.toThrow('all cancelled')
    await expect(ping(ab.host)).resolves.toBe('pong')
    ab.release.release()
    await allClosed.promise
    expect([ab.host.openClients(), ab.host.connectionCount()]).toEqual([0, 2])
    abortConn.close()

    const [c2P, c2R] = [barrier(), barrier()]
    const mix = await startStagedHost('ready', {
      holdUpgrade: (c) => (c === 2 ? (c2P.release(), c2R.promise) : undefined)
    })
    const [mixConn, ab2] = [
      new RemoteRuntimeRequestConnection(mix.host.connection),
      new AbortController()
    ]
    const shortReq = mixConn.request('status.ping', undefined, 80)
    const longReq = mixConn.request('status.ping', undefined, 5e3)
    const abReq = mixConn.request('status.ping', undefined, 5e3, ab2.signal)
    await mix.paused.promise
    ab2.abort(new Error('cancelled'))
    await expect(abReq).rejects.toThrow('cancelled')
    latchHost(mix.host)
    mix.release.release()
    await c2P.promise
    await expect(shortReq).rejects.toThrow(/Timed out/)
    c2R.release()
    expect([(await longReq).ok, mix.host.requests]).toEqual([true, ['status.ping over v2']])
    mixConn.close()
  })

  it('replaces superseded fallback dials once and stops retries/status checks once deadline expires', async () => {
    for (const mode of ['own', 'sub'] as const) {
      const [paused, release] = [barrier(), barrier()]
      let refuseV2 = true
      const host = await startHost('current', nacl.box.keyPair(), {
        onHello: ({ connIndex, hello, ws }) =>
          connIndex === 1 && refuseV2 && !hello.publicKeyB64
            ? ((refuseV2 = false), ws.close(4001, 'pre-v2'), true)
            : false,
        beforeReply: (c, o) =>
          c === 2 && o === 0 ? (paused.release(), release.promise) : undefined
      })
      const events: unknown[] = []
      const push = (e: unknown) => events.push(e)
      const pending =
        mode === 'own'
          ? ownReq(host)
          : subHost(host, { onResponse: noop, onError: push, onClose: () => push('c') })
      await paused.promise
      latchHost(host)
      release.release()
      const res = await pending
      if ('close' in res) {
        res.close()
      }
      expect([events, host.authFramings]).toEqual([[], ['v2']])
    }
    let now = 1e3
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const expire = {
        onHello: ({ ws }: { ws: WebSocket }) => ((now += 60), ws.close(4001, 'refused'), true)
      }
      const err = { code: 'runtime_timeout', data: { requestSent: false } }
      for (const kind of ['pre-v2', 'current'] as const) {
        const h = await startHost(kind, nacl.box.keyPair(), expire)
        if (kind === 'current') {
          latchHost(h)
        }
        await expect(
          kind === 'pre-v2' ? subHost(h, undefined, 50) : ownReq(h, 50)
        ).rejects.toMatchObject(err)
        expect(h.connectionCount()).toBe(1)
      }
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('serializes cross-process latch writes, caches unchanged reads, and wires activateBackendRuntime', async () => {
    const url = pathToFileURL(
      resolve('src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts')
    ).href
    const script = (p: string) =>
      `import { configureRemoteRuntimeE2EEV2HostLatch as c, remoteRuntimeE2EEV2HostLatchStore as g } from ${JSON.stringify(url)};c(${JSON.stringify(userDataPath)});const s=g();for(let i=0;i<15;i++)s.latch(${JSON.stringify(p)}+i);`
    const run = promisify(execFile)
    await Promise.all(
      ['procA-', 'procB-'].map((p) => run(process.execPath, ['--import', 'tsx', '-e', script(p)]))
    )
    const file = join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME)
    const fresh = createNodeE2EEV2HostLatchStore(file)
    const ok = [...Array(15).keys()].every(
      (i) => fresh.isLatched(`procA-${i}`) && fresh.isLatched(`procB-${i}`)
    )
    expect(ok).toBe(true)
    const readSpy = vi.spyOn(boundedFileReader, 'readNodeFileSyncWithinLimit')
    try {
      await fresh.hydrate()
      expect(readSpy).toHaveBeenCalledTimes(0)
      createNodeE2EEV2HostLatchStore(file).latch('procC-0')
      readSpy.mockClear()
      await fresh.hydrate()
      expect([readSpy.mock.calls.length, fresh.isLatched('procC-0')]).toEqual([1, true])
    } finally {
      readSpy.mockRestore()
    }
    const key = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
    writeFileSync(file, JSON.stringify({ version: 1, hosts: [key] }))
    configureLatch(null)
    const prev = appEnv.hasAppEnvironment() ? appEnv.getAppEnvironment() : null
    let closeObs = async () => {}
    appEnv.setAppEnvironment({
      getPath: (n) => (n === 'userData' ? userDataPath : tmpdir()),
      getAppPath: () => process.cwd(),
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: noop,
      exit: noop,
      getAppMetrics: () => []
    })
    const host = {
      userDataPath,
      supervised: false,
      options: {},
      prepareCliLauncher: async () => {},
      prepareSecrets: () => Promise.reject(new Error('stop-after-latch')),
      runQuitHandlers: noop
    }
    try {
      await expect(
        activateBackendRuntime(host, noop, new BackendCoreProfileShutdown(), (c) => (closeObs = c))
      ).rejects.toThrow('stop-after-latch')
      const frame = createRemoteRuntimeClientHandshake(key).framing
      expect([latchStore().isLatched(key), frame]).toEqual([true, 'v2'])
    } finally {
      await closeObs()
      if (prev) {
        appEnv.setAppEnvironment(prev)
      }
    }
  })

  it('keeps genuine downgrade attacks strictly blocked', async () => {
    const kp = nacl.box.keyPair()
    const pub = Buffer.from(kp.publicKey).toString('base64')
    latchStore().latch(pub)
    const down = await startHost('current', kp, {
      onHello: ({ ws }) => (ws.send(JSON.stringify({ type: 'e2ee_ready' })), true)
    })
    await expect(ping(down)).rejects.toThrow()
    expect([down.connectionCount(), down.requests]).toEqual([1, []])
    const ref = await startHost('current', kp, {
      onHello: ({ hello, ws }) => (!hello.publicKeyB64 ? (ws.close(4001, 'Fake'), true) : false)
    })
    await expect(ping(ref)).rejects.toThrow(/E2EE v2/)
    await expect(subHost(ref)).rejects.toThrow()
    expect(ref.requests.filter((r) => r.startsWith('test.subscribe'))).toEqual([])
    const err = remoteRuntimeReadyError('downgrade_refused')!
    const spy = vi.spyOn(latchStore(), 'isLatched').mockReturnValue(null)
    try {
      const rnd = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')
      const h = createRemoteRuntimeClientHandshake(rnd)
      expect(() => h.helloText()).toThrow(/latched to E2EE v2/)
      const chk = createRemoteRuntimeClientHandshake(pub, { latchedHostCheck: true })
      expect([
        chk.v2Refusal(err),
        h.acceptReadyText('{"type":"e2ee_ready"}'),
        h.v2Refusal(err)
      ]).toEqual([null, 'downgrade_refused', null])
    } finally {
      spy.mockRestore()
    }
  })
})
