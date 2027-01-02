import { checkOpenCodeTerminals } from '../../pty/opencode-terminal-profile'
import { execFileSync } from 'node:child_process'
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, assert, expect, it, onTestFinished, vi } from 'vitest'
import * as backend from '../../pty/rust-pty-host/pty-backend'
import { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { resolveRustPtyHostBinary } from '../../pty/rust-pty-host/rust-pty-binary-path'
import { providerRelayInstanceClient } from '../../provider-relay/provider-relay-instance-signals'
import { HostTerminalPolicy } from '../admission/host-terminal-policy'
import {
  tryCrossProtocolDaemonHandover,
  trySameProtocolDaemonHandover
} from '../launch/daemon-live-handover'
import * as daemonLiveHandoverGate from '../launch/daemon-live-handover-gate'
import { retireLegacyHandoverSource } from '../launch/daemon-live-handover-rebind'
import { createNoopDaemonFileLog } from '../observability/daemon-file-log'
import { DaemonConnectionLostError, DaemonRequestTimeoutError } from '../protocol/daemon-errors'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { createRestartedProvider } from '../providers/lifecycle/daemon-provider-restart'
import { DaemonPtyAdapter } from '../providers/adapter/daemon-pty-adapter'
import {
  disconnectDaemon,
  getProviderRelayHostClients,
  replaceDaemonProvider,
  installDaemonProvider
} from '../providers/lifecycle/daemon-provider-state'
import { findUnlistedLiveDaemon } from '../providers/lifecycle/unlisted-live-daemon'
import {
  adoptRetainedRelay,
  connectRetainedRelays,
  createLegacyDaemonAdapters
} from '../providers/routing/daemon-legacy-adapters'
import * as legacyExitProof from '../providers/routing/daemon-legacy-exit-proof'
import { DegradedDaemonPtyProvider } from '../providers/routing/degraded-daemon-pty-provider'
import { DaemonPtyRouter } from '../providers/routing/daemon-pty-router'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import * as terminal from '../terminal-host/terminal-host-handover'
import { writeHandoverBundle } from '../terminal-host/terminal-host-handover-bundle-writer'
import { DaemonClient } from '../transport/client/daemon-client'
import { DaemonHandoverController, type DaemonHandoverContext } from './daemon-handover-requests'
import { DaemonServer } from './daemon-server'
import { DaemonServerLifecycle } from './daemon-server-lifecycle'

function handoverFixture<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handover methods and host identity fields used by this controller are exercised here.
  return value as T
}

async function exporting(importFirst = false, bundlePath = 'bundle') {
  const controller = new DaemonHandoverController(73)
  const client = { hostPid: 123, isClosed: false }
  vi.spyOn(backend, 'getActiveRustPtyHostClient').mockReturnValue(
    handoverFixture<RustPtyHostClient>(client)
  )
  const detach = vi.spyOn(backend, 'detachSharedRustPtyHostClient').mockResolvedValue()
  const rustHostEndpoint = { socketPath: 's', tokenPath: 't', pidPath: 'p' }
  vi.spyOn(terminal, 'exportTerminalHostHandover').mockResolvedValue({
    ok: true,
    exportedCount: 1,
    bundlePath,
    rustHostEndpoint
  })
  const sessions = new Map([['s', { detachForHandover: () => {} }]])
  let [idle, exited] = [false, false]
  const onExit = () => void (exited = true)
  const lifecycle = new DaemonServerLifecycle({
    protocolVersion: 73,
    initialAdoptionTimeoutMs: 1000,
    clock: { now: Date.now, setTimeout, clearTimeout: () => {} },
    endpoint: handoverFixture({ unlinkOwnedArtifacts: () => {} }),
    log: createNoopDaemonFileLog(),
    isIdle: () => idle,
    disposeResources: async () => {},
    onIdleShutdown: onExit,
    onRpcShutdown: onExit,
    onShutdownRequested: () => {}
  })
  const ctx = handoverFixture<DaemonHandoverContext>({
    tokenPath: () => 'token',
    log: createNoopDaemonFileLog,
    hostHandover: () => ({ sessions }),
    stopHostTerminals: () => {},
    relays: () => ({ idle: () => idle }),
    lifecycle: () => lifecycle,
    admission: () => ({ inFlight: 0 }),
    connections: () => ({ size: 1, get: () => ({}), hasOnlyTransportsFor: () => true })
  })
  const importBundle = (bundlePath: string) =>
    controller.answer(
      { type: 'importHandoverState', id: 'import', payload: { bundlePath, rustHostEndpoint } },
      'caller',
      ctx
    )
  if (importFirst) {
    vi.spyOn(terminal, 'importTerminalHostHandover').mockResolvedValueOnce({
      importedCount: 2,
      failedCount: 1
    })
    await importBundle('prior')
  }
  await controller.answer(
    { type: 'exportHandoverState', id: 'export', payload: { targetProtocolVersion: 74 } },
    'caller',
    ctx
  )
  const complete = () =>
    controller.answer({ type: 'completeHandoverRetirement', id: 'finish' }, 'caller', ctx)
  const abort = () => controller.answer({ type: 'abortHandoverState', id: 'abort' }, 'caller', ctx)
  const f = { importBundle, controller, client, lifecycle, complete, abort, detach, sessions }
  return { ...f, drain: () => void (idle = true), exited: () => exited }
}

it('replays a committed import through export, chat drain and retirement while refusing new bundles', async () => {
  const f = await exporting(true)
  const replay = async () => {
    expect(await f.importBundle('prior')).toEqual({ ok: true, importedCount: 2, failedCount: 1 })
    await expect(f.importBundle('new')).rejects.toThrow('Handover export or retirement in progress')
  }
  await replay()
  await f.complete()
  await replay()
  f.drain()
  await f.complete()
  await replay()
})

it('joins concurrent completions and notices the last chat draining during detach without another event', async () => {
  const f = await exporting()
  const pending = Promise.withResolvers<void>()
  f.detach.mockReturnValue(pending.promise)
  const first = f.complete()
  await Promise.resolve()
  expect(f.sessions.size).toBe(0)
  const second = f.complete()
  f.drain()
  pending.resolve()
  expect(await first).toEqual({ retiring: true })
  expect(await second).toEqual({ retiring: true })
  expect(await f.complete()).toEqual({ retiring: true })
  expect(f.controller.isRetired).toBe(true)
})

it('keeps a concurrent completion when the lease expires during an ownership check', async () => {
  vi.useFakeTimers()
  const f = await exporting()
  f.client.isClosed = true
  vi.spyOn(backend, 'getActiveRustPtyHostClient').mockReturnValue(
    handoverFixture<RustPtyHostClient>({ hostPid: 456 })
  )
  const ownership = Promise.withResolvers<boolean>()
  vi.spyOn(backend, 'isDetachedRustPtyHostOwnedByAnotherDaemon').mockReturnValue(ownership.promise)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.controller.busy).toBe(true)
  expect(await f.complete()).toEqual({ retiring: false, retainedForChats: true })
  ownership.resolve(true)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.controller.isDrainingForRelays).toBe(true)
  expect(f.exited()).toBe(false)
  expect(f.detach).not.toHaveBeenCalled()
})

it('deletes the bundle when its claimant never confirmed the import', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-ho-bundle-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const bundlePath = join(dir, '.ho-bundle-1.json')
  await writeFile(bundlePath, 'launch environment')
  const f = await exporting(false, bundlePath)
  f.client.isClosed = true
  vi.spyOn(backend, 'isDetachedRustPtyHostOwnedByAnotherDaemon').mockResolvedValue(true)
  await f.abort()
  await expect(access(bundlePath)).rejects.toMatchObject({ code: 'ENOENT' })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await backend.shutdownSharedRustPtyHostClient({ forceKill: true })
  backend.configureDetachedRustPtyHost(null)
})

it
  .skipIf(process.platform === 'win32')
  .each([
    'connected',
    'disconnected',
    'lost reply',
    'post-claim disconnect',
    'pre-claim disconnect',
    'lost prepare and failed abort',
    'delayed commit with source close held',
    'delayed commit before router hello',
    'delayed commit after router connect',
    'delayed commit degraded before hello',
    'delayed commit degraded after connect',
    'delayed commit final exit'
  ])(
  'preserves detached chats and a counting shell on upgrade (%s)',
  async (scenario) => {
    if (!(await resolveRustPtyHostBinary())) {
      return
    }
    const dir = await mkdtemp(join(tmpdir(), 'orca-chat-ho-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const interrupted = scenario === 'post-claim disconnect'
    const delayed = scenario.startsWith('delayed commit')
    const aborted = scenario === 'pre-claim disconnect'
    let [claimed, retired] = [false, false]
    backend.configureDetachedRustPtyHost(dir, { isOwnedByAnotherDaemon: async () => claimed })
    const ep = (v: number) => ({
      protocolVersion: v,
      socketPath: join(dir, `daemon-v${v}.sock`),
      tokenPath: join(dir, `daemon-v${v}.token`),
      pidPath: join(dir, `daemon-v${v}.pid`)
    })
    const plainV = RUST_PTY_HANDOVER_PROTOCOL_VERSION - 1
    const legacyV = RUST_PTY_HANDOVER_PROTOCOL_VERSION
    const currentV = RUST_PTY_HANDOVER_PROTOCOL_VERSION + 1
    const [plainEp, legacy, current] = [ep(plainV), ep(legacyV), ep(currentV)]
    const legacyVersions = [plainV, legacyV]
    const ledgerDir = join(dir, 'terminals')
    const policy = () => new HostTerminalPolicy(null, { ORCA_DAEMON_MAX_HOST_TERMINALS: '2' })
    const writePid = (p: string, launchNonce: string) =>
      writeFile(p, JSON.stringify({ pid: process.pid, launchNonce }))
    await writePid(legacy.pidPath, 'source')
    type Options = Omit<ConstructorParameters<typeof DaemonServer>[0], 'spawnSubprocess'>
    const makeServer = (opts: Options) =>
      new DaemonServer({ spawnSubprocess: createPtySubprocess, ...opts })
    const quota = () => ({ hostTerminalLedgerDir: ledgerDir, terminalLimitPolicy: policy() })
    const onIdleShutdown = () => void (retired = true)
    const source = makeServer({ ...legacy, ...quota(), launchNonce: 'source', onIdleShutdown })
    const target = makeServer({ ...current, ...quota() })
    // Both test servers share one Node process. Give the second ledger a distinct live PID.
    Object.assign(target.automaticWork.gate['host']['ledger'], { pid: process.ppid })
    const plain = delayed ? makeServer({ ...plainEp, launchNonce: 'plain' }) : null
    if (plain) {
      await writePid(plainEp.pidPath, 'plain')
    }
    const [old, next, plainClient] = [legacy, current, plainEp].map((ep) => new DaemonClient(ep))
    const ownerExecutable = join(dir, 'orca-provider-exec')
    const srcC = resolve(__dirname, '../../../../native/provider-exec/provider-exec.c')
    execFileSync('cc', ['-std=c11', '-O2', srcC, '-o', ownerExecutable])
    const eventually = (fn: () => unknown) => vi.waitFor(fn, { timeout: 5000 })
    const req = (c: DaemonClient, t: string, p?: unknown) => c.request(t, p)
    const spec = {
      command: process.execPath,
      args: ['-e', `process.stdin.on('data', d=>require('fs').appendFileSync('turn',d))`],
      cwd: dir,
      ownerExecutable,
      env: {}
    }
    const spawn = (chatKey: string) =>
      old.request<{ relayId: string; pid: number }>('relaySpawn', { chatKey, spec })
    const attach = (relayId: string) => req(old, 'relayAttach', { relayId, fromSeq: 0 })
    const closeRelay = (c: DaemonClient, relayId: string) => req(c, 'relayClose', { relayId })
    const session = { sessionId: 'count', cols: 80, rows: 24 }
    const profile = 'aa557332-6149-4198-a411-592ef0cfbff5'
    const home = join(dir, profile, 'data')
    await Promise.all([source.start(), target.start(), plain?.start()])
    try {
      await Promise.all([old.ensureConnectedWithin(3000), plain && plainClient.ensureConnected()])
      const shell = await old.request<{ pid: number; incarnationId: string }>('createOrAttach', {
        ...session,
        env: {
          PATH: '/usr/bin:/bin',
          TERM: 'xterm-256color',
          ORCA_DATA_ACCOUNT_PROVIDER: 'opencode',
          ORCA_DATA_ACCOUNT_DATA_HOME: home,
          XDG_DATA_HOME: home
        }
      })
      let output = ''
      old.onEvent((event) => void (output += JSON.stringify(event)))
      await req(old, 'write', {
        sessionId: 'count',
        data: 'i=0; while true; do i=$((i+1)); echo count-$i; sleep 0.1; done\n'
      })
      await eventually(() => expect(output).toContain('count-2'))
      const [idle, active] = [await spawn('idle'), await spawn('active')]
      await attach(active.relayId)
      const write = (data: string) => req(old, 'relayWrite', { relayId: active.relayId, data })
      await write('before')
      const turn = async () => (await readFile(join(dir, 'turn'), 'utf8')).trim()
      await eventually(async () => expect(await turn()).toBe('before'))
      old.disconnect()
      await old.ensureConnectedWithin(3000)
      const oldExport = (targetProtocolVersion?: number) =>
        req(old, 'exportHandoverState', { targetProtocolVersion })
      const declined = (reason: string) => ({ ok: false, reason })
      for (const p of [undefined, legacyV, currentV + 0.5]) {
        expect(await oldExport(p)).toEqual(declined('provider_relays_active'))
      }
      if (scenario === 'lost prepare and failed abort') {
        const prepare = RustPtyHostClient.prototype.prepareHandover
        vi.spyOn(RustPtyHostClient.prototype, 'prepareHandover').mockImplementationOnce(
          async function (this: RustPtyHostClient, id) {
            await prepare.call(this, id)
            throw new Error('prepare timed out')
          }
        )
        vi.spyOn(RustPtyHostClient.prototype, 'abortHandover').mockRejectedValueOnce(
          new Error('abort timed out')
        )
        await expect(oldExport(currentV)).rejects.toThrow('prepare timed out')
        expect(await oldExport(currentV)).toEqual(declined('handover_already_in_progress'))
        old.disconnect()
        await old.ensureConnectedWithin(3000)
        await eventually(async () =>
          expect(await req(old, 'canImportHandover')).toEqual({ ok: true })
        )
        await req(old, 'createOrAttach', { ...session, attachOnly: true })
        output = ''
        await eventually(() => expect(output).toMatch(/count-\d+/))
        return
      }
      old.disconnect()
      vi.spyOn(daemonLiveHandoverGate, 'liveHandoverDeclineReason').mockResolvedValue(null)
      if (scenario === 'connected') {
        const requests = vi.spyOn(DaemonClient.prototype, 'request')
        const staged = await trySameProtocolDaemonHandover({
          ...legacy,
          runtimeDir: dir,
          launchStaged: async (socketPath, tokenPath) => {
            const srv = makeServer({ socketPath, tokenPath, protocolVersion: legacyV })
            await srv.start()
            return { socketPath, tokenPath, shutdown: srv.shutdown, isAlive: () => true }
          }
        })
        const index = requests.mock.calls.findIndex(([type]) => type === 'exportHandoverState')
        expect(await requests.mock.results[index]?.value).toEqual(
          declined('provider_relays_active')
        )
        requests.mockRestore()
        expect(staged).toBeNull()
        expect(source.host.listSessions()).toHaveLength(1)
      }
      const original = DaemonClient.prototype.request
      let completions = 0
      const spy = vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(async function (
        this: DaemonClient,
        ...args
      ) {
        const [type] = args
        if (type === 'completeHandoverRetirement') {
          completions++
          if (delayed) {
            throw new DaemonRequestTimeoutError('commit delayed past probe')
          }
          if (interrupted && completions === 1) {
            this.disconnect()
            throw new Error('updater stopped')
          }
          claimed = true
        }
        const reply = await original.apply(this, args)
        if (type === 'exportHandoverState' && aborted) {
          this.disconnect()
          throw new DaemonConnectionLostError('interrupted')
        }
        if (type === 'completeHandoverRetirement' && (scenario === 'lost reply' || interrupted)) {
          throw new DaemonRequestTimeoutError('lost')
        }
        return reply
      })
      const retained = new Set<DaemonClient>()
      const checkRetainedRelay = async (word: string, expected: string) => {
        await connectRetainedRelays(dir, retained)
        const clients = async () => getProviderRelayHostClients()
        const relay = await providerRelayInstanceClient(clients, 'source', 3000)
        expect(relay?.getDaemonIdentity()?.retainedForChats).toBe(true)
        await req(relay!, 'relayAttach', { relayId: active.relayId, fromSeq: 0 })
        await req(relay!, 'relayWrite', { relayId: active.relayId, data: word })
        await eventually(async () => expect(await turn()).toBe(expected))
        return relay!
      }
      if (delayed) {
        vi.spyOn(legacyExitProof, 'supportsLegacyDaemonExitProof').mockReturnValue(false)
        const host = backend.getActiveRustPtyHostClient()!
        const close = host['closeInternal'].bind(host)
        const held = scenario.endsWith('close held')
        if (held) {
          host['closeInternal'] = () => {}
        }
        const legacyAdapters = await createLegacyDaemonAdapters(
          dir,
          dir,
          current,
          retained,
          legacyVersions
        )
        spy.mockRestore()
        expect(legacyAdapters.map((a) => a.protocolVersion).sort()).toEqual([plainV, legacyV])
        const opts = {
          current: new DaemonPtyAdapter({ ...current, historyPath: dir, runtimeDir: dir }),
          legacy: legacyAdapters,
          onLegacyRetainedForChats: (a: DaemonPtyAdapter) => adoptRetainedRelay(dir, retained, a)
        }
        const subscribe = () => () => {}
        const empty = { onData: subscribe, onExit: subscribe, listProcesses: async () => [] }
        const fallback = handoverFixture<DaemonPtyAdapter>(empty)
        let router = scenario.includes('degraded')
          ? new DegradedDaemonPtyProvider({ ...opts, fallback })
          : new DaemonPtyRouter(opts)
        installDaemonProvider(null, router, retained)
        try {
          const earlyExit = scenario.endsWith('final exit')
          await next.ensureConnected()
          const second = { ...session, sessionId: 'second' }
          expect(await req(next, 'createOrAttach', second)).toMatchObject({
            hostTerminalUsage: { terminalsInUse: 2, maxTerminals: 2 }
          })
          if (held) {
            expect(host.isClosed).toBe(false)
            close(new Error('delayed source close'))
          }
          await req(next, 'kill', second)
          if (earlyExit || scenario.includes('before')) {
            claimed = true
            await eventually(() => expect(source['handover'].isDrainingForRelays).toBe(true))
            if (earlyExit) {
              await old.ensureConnected()
              await closeRelay(old, idle.relayId)
              await closeRelay(old, active.relayId)
              await eventually(() => expect(retired).toBe(true))
            }
          }
          await (router instanceof DaemonPtyRouter
            ? router.discoverLegacySessions()
            : router.discoverDaemonSessions())
          claimed = true
          await eventually(() =>
            expect(router.getLegacyAdapters().map((a) => a.protocolVersion)).toEqual([plainV])
          )
          if (!earlyExit) {
            if (scenario.endsWith('after connect') && router instanceof DegradedDaemonPtyProvider) {
              const restarted = createRestartedProvider(router, new DaemonPtyAdapter(current), dir)
              assert.instanceOf(restarted, DaemonPtyRouter)
              await restarted.discoverLegacySessions()
              router.disposeProviderOnly()
              await opts.current.disconnectOnly()
              replaceDaemonProvider(restarted)
              router = restarted
            }
            const relay = await checkRetainedRelay('after', 'before\nafter')
            // PTY event routing was detached; only watchProviderRelayClient's tool-relay listener remains.
            expect(relay['eventListeners']['listeners']).toHaveLength(1)
            expect(relay['disconnectedListeners']['listeners']).toHaveLength(1)
            expect(relay.legacyReleaseListeners.size).toBe(0)
            await closeRelay(relay, idle.relayId)
            await closeRelay(relay, active.relayId)
          }
          await eventually(() => expect(retired && retained.size === 0).toBe(true))
          expect((await router.listProcesses()).map((p) => p.id)).toEqual(['count'])
          await expect(checkOpenCodeTerminals(router, profile, () => 'Build')).rejects.toThrow(
            'Build'
          )
          const plainAdapter = router.getLegacyAdapters()[0]
          plainClient.disconnect()
          await plain!.shutdown()
          await expect(router.listProcesses()).rejects.toThrow()
          if (router instanceof DaemonPtyRouter) {
            vi.spyOn(router['legacyExitProof'], 'hasExited').mockReturnValue(true)
            await router.listProcesses()
            expect(router['drainedLegacy']['retainedUnsubscribers'].size).toBe(0)
            expect(plainAdapter.getProviderRelayClient()!.legacyReleaseListeners.size).toBe(0)
          }
        } finally {
          await disconnectDaemon()
        }
        return
      }
      if (aborted) {
        expect(await tryCrossProtocolDaemonHandover({ legacy, current })).toBe('skipped')
      } else {
        expect(
          await createLegacyDaemonAdapters(dir, dir, current, retained, legacyVersions)
        ).toEqual([])
        expect(retained.size).toBe(1)
        expect(completions).toBe(interrupted ? 2 : 1)
      }
      spy.mockRestore()
      if (scenario === 'lost reply') {
        expect(await retireLegacyHandoverSource(old, legacy, 'different-start')).toBe('unknown')
      }
      await eventually(() => expect(source.host.listSessions()).toHaveLength(aborted ? 1 : 0))
      await old.ensureConnectedWithin(3000)
      await access(legacy.pidPath)
      await Promise.all([attach(idle.relayId), attach(active.relayId)])
      await write('after')
      await eventually(async () => expect(await turn()).toBe('before\nafter'))
      expect(() => process.kill(idle.pid, 0)).not.toThrow()
      if (!aborted) {
        await expect(req(old, 'createOrAttach', { ...session, sessionId: 'new' })).rejects.toThrow(
          /temporarily unavailable/
        )
        expect(await spawn('new')).toEqual({
          refused: 'unavailable',
          noSpawn: 'daemon-pre-spawn-refusal'
        })
        expect(await oldExport(currentV)).toEqual(declined('handover_already_in_progress'))
        expect(await req(old, 'shutdownIfIdle')).toEqual({ retiring: false })
        await next.ensureConnectedWithin(3000)
        if (interrupted) {
          await connectRetainedRelays(dir, retained)
          expect([...retained][0]?.getDaemonIdentity()?.retainedForChats).toBe(true)
        }
        if (scenario === 'connected') {
          vi.mocked(daemonLiveHandoverGate.liveHandoverDeclineReason).mockResolvedValueOnce(
            'host already gone'
          )
          expect(
            await createLegacyDaemonAdapters(dir, dir, current, undefined, legacyVersions)
          ).toEqual([])
          old.disconnect()
          installDaemonProvider(null, new DaemonPtyAdapter(current), retained)
          try {
            await checkRetainedRelay('inventory', 'before\nafter\ninventory')
            await expect(findUnlistedLiveDaemon(dir)).resolves.toBeNull()
          } finally {
            await disconnectDaemon()
          }
          await old.ensureConnectedWithin(3000)
        }
      }
      const owner = aborted ? old : next
      expect(await req(owner, 'createOrAttach', { ...session, attachOnly: true })).toMatchObject({
        isNew: false,
        pid: shell.pid,
        incarnationId: shell.incarnationId
      })
      output = ''
      owner.onEvent((event) => void (output += JSON.stringify(event)))
      await eventually(() => expect(output).toMatch(/count-\d+/))
      await req(owner, 'kill', { sessionId: 'count' })
      await closeRelay(old, idle.relayId)
      expect(retired).toBe(false)
      if (scenario === 'disconnected') {
        old.disconnect()
        await eventually(() => expect(source['connections'].size).toBe(0))
        await source['relays'].close(active.relayId, undefined)
      } else {
        expect(await closeRelay(old, active.relayId)).toEqual({ closed: true })
      }
      if (!aborted) {
        await eventually(() => expect(retired).toBe(true))
        await expect(access(legacy.tokenPath)).rejects.toThrow()
        if (interrupted) {
          await eventually(() => expect(retained.size).toBe(0))
        }
      }
    } finally {
      vi.restoreAllMocks()
      old.disconnect()
      next.disconnect()
      plainClient.disconnect()
      await Promise.all([plain?.shutdown(), target.shutdown(), source.shutdown()])
    }
  },
  30000
)

it('ends a handover write that never returns, so no terminal stays locked in the old daemon', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-handover-hang-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => void vi.useRealTimers())
  const stuck = Promise.withResolvers<null>()
  const written = writeHandoverBundle(
    dir,
    { version: 2, killedTombstones: [], automaticSessionIds: [] },
    [{ exportHandoverRecord: () => stuck.promise }]
  )
  const failure = expect(written).rejects.toThrow('took over 8000 ms')
  await vi.advanceTimersByTimeAsync(3_000)
  await vi.advanceTimersByTimeAsync(8_000)
  await failure
  vi.useRealTimers()
  stuck.resolve(null)
  await vi.waitFor(async () => expect(await readdir(dir)).toEqual([]))
})
