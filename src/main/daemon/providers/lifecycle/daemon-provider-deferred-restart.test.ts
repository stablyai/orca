import { spawn } from 'node:child_process'
import { once } from 'node:events'
import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  beginProviderRelaySpawn,
  providerRelayStartsCovered,
  trackManagedProviderRelayOwnership
} from '../../../provider-relay/provider-relay-ownership'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import * as inProcessSessions from '../../../providers/pty/kill-all'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { listLocalProcessesForExitProofFromRuntimeController } from '../../../ipc/pty/runtime/inventory-operations'
import { planLegacyWorkerTerminalRecovery } from '../../../runtime/orchestration/terminal-authority/release/orchestration-legacy-worker-terminal-recovery'
import { WorkerTerminalProcessExitProof } from '../../../runtime/orchestration/terminal-authority/release/worker-terminal-process-exit-proof'
import { RuntimeLegacyWorkerTerminalRecoveryController } from '../../../runtime/orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-controller'
import * as systemBoot from '../../../system/system-boot'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import {
  prepareDaemonReplacement,
  reclaimPreviousBootDaemonPid
} from '../../launch/daemon-replacement-preflight'
import * as launcher from '../../launch/daemon-out-of-process-launcher'
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonClient } from '../../transport/client/daemon-client'
import { relayRuntimeDirFor } from '../../provider-relay/lazy-relay-daemon-host'
import { DaemonRelayServer } from '../../server/daemon-relay-server'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { deferredDaemonPreviewToken, resolveDaemonPreviewNonce } from './daemon-deferred-preview'
import { DaemonServer } from '../../server/daemon-server'
import { startDaemon } from '../../server/daemon-main'
import { ensureDaemonSocketDir } from '../../endpoint/publication/daemon-socket-endpoint-path'
import {
  loadDaemonSocketBindRefusal,
  SOCKET_BIND_REFUSED_MARKER
} from '../../endpoint/publication/daemon-unix-socket-path'
import { hasLiveOrUnprovenDaemonInDir } from '../../endpoint/publication/daemon-live-endpoint-scan'
import { createRecordingMockSubprocess } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { createDaemonRestartHandler } from '../../../ipc/pty/ipc/daemon-restart-confirmation'
import { registerDaemonManagementHandlers } from '../../../ipc/pty/ipc/pty-management'
import { withManualRetry } from '../../../startup/pty-startup/desktop-daemon-retry'
import { createLocalPtyStartupPromises } from '../../../ipc/pty/provider/local-startup-promises'
import { initDaemonPtyProvider } from './daemon-provider-init'
import { cleanupCurrentProtocolRelayDaemon } from './daemon-provider-deferred-restart'
import { captureWindowsIdleStop, restartDaemon } from './daemon-provider-restart'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import * as windowsProcesses from '../../../windows/windows-process-table'
import { isDaemonIncarnationProvenStopped } from './daemon-current-adapter'
import {
  canRecoverPersistentLocalPtys,
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  installDaemonProvider,
  listLiveDaemonPtyIds,
  registerDeferredDaemonProviderInitializer,
  shutdownDaemon,
  waitForDrainingDaemonInits
} from './daemon-provider-state'

it('preserves a live PID record when another cleanup briefly holds it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-restart-'))
  const pidPath = getDaemonPidPath(dir)
  const record = JSON.stringify({ pid: process.pid })
  try {
    await writeFile(pidPath, record)
    const realReadFile = fsPromises.readFile
    using _reads = vi
      .spyOn(fsPromises, 'readFile')
      .mockImplementationOnce(realReadFile)
      .mockRejectedValueOnce(Object.assign(new Error('held'), { code: 'ENOENT' }))
    const reclaimed = await reclaimPreviousBootDaemonPid(
      pidPath,
      getDaemonSocketPath(dir),
      () => false
    )
    expect(await realReadFile(pidPath, 'utf8')).toBe(record)
    expect(reclaimed).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reclaims dead endpoint records only with proof of PID reuse across boots or users', async () => {
  const runtimeDir = await mkdtemp(join(tmpdir(), 'orca-restart-'))
  const relayDir = relayRuntimeDirFor(runtimeDir)
  const pidPath = getDaemonPidPath(runtimeDir)
  const relayPidPath = getDaemonPidPath(relayDir)
  const owner = { pid: process.pid, startedAtMs: 1, launchNonce: 'primary' }
  const prepare = () =>
    prepareDaemonReplacement({
      runtimeDir,
      socketPath: getDaemonSocketPath(runtimeDir),
      tokenPath: getDaemonTokenPath(runtimeDir),
      entryPath: 'daemon-entry.js',
      recoveryDeadlineMs: Number.POSITIVE_INFINITY,
      attributedReason: null,
      initialOwner: owner,
      restartOwner: null,
      adoptionIdentity: null,
      releaseAdoptionClient: () => {},
      takeAdoptionClient: () => null,
      preserveDaemon: async () => {
        throw new Error('Unexpected adoption')
      },
      launchNonce: 'fresh'
    })
  const boot = vi.spyOn(systemBoot, 'readSystemBootId').mockResolvedValue('first')
  try {
    await mkdir(relayDir)
    const record = JSON.stringify({ ...owner, bootId: 'first' })
    await writeFile(pidPath, record)
    await writeFile(
      relayPidPath,
      JSON.stringify({ ...owner, launchNonce: 'relay', bootId: 'first' })
    )
    await expect(prepare()).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
    expect(await readFile(pidPath, 'utf8')).toBe(record)

    if (process.platform === 'linux' && process.getuid) {
      using kill = vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      })
      await expect(prepare()).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      using _uid = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid() + 1)
      await expect(prepare()).resolves.toBeNull()
      await expect(readFile(pidPath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(kill.mock.calls.every(([, signal]) => signal === 0)).toBe(true)
      await writeFile(pidPath, record)
    }

    boot.mockResolvedValue('second')
    await expect(prepare()).resolves.toBeNull()
    await expect(cleanupCurrentProtocolRelayDaemon(runtimeDir, () => false, null)).resolves.toEqual(
      {
        killedCount: 0
      }
    )
    await expect(readFile(pidPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(relayPidPath)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    boot.mockRestore()
    await rm(runtimeDir, { recursive: true, force: true })
  }
})

it('preserves the owner when quit cancels a restart during the SIGTERM wait', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-restart-'))
  const pidPath = getDaemonPidPath(dir)
  const owner = { pid: 4_242_424, startedAtMs: 1, launchNonce: 'approved' }
  const record = JSON.stringify(owner)
  let canceled = false
  using _identity = vi.spyOn(pidIdentity, 'inspectDaemonProcessIdentity').mockResolvedValue('match')
  using kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    if (signal === 0) {
      canceled = true
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    }
    return true
  })
  try {
    await writeFile(pidPath, record)
    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      launcher: launcher.createOutOfProcessLauncher(dir)
    })
    await expect(spawner.ensureRunning(undefined, owner, () => canceled)).rejects.toBeInstanceOf(
      DaemonEndpointOwnershipError
    )
    expect(kill.mock.calls.map(([, signal]) => signal).filter(Boolean)).toEqual(['SIGTERM'])
    expect(await readFile(pidPath, 'utf8')).toBe(record)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reports a discovered daemon and refuses to replace a different start with the same PID', async () => {
  const fallback = getLocalPtyProvider()
  const dir = getDaemonRuntimeDir()
  const options = {
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir),
    pidPath: getDaemonPidPath(dir),
    startedAtMs: 1_700_000_000_000,
    hostTerminalLedgerDir: join(dir, 'terminals'),
    spawnSubprocess: () => {
      throw new Error('Unexpected session')
    },
    ptySpawnHealthCheck: async () => {}
  }
  const incumbent = new DaemonServer({ ...options, launchNonce: 'found' })
  const successor = new DaemonServer({ ...options, launchNonce: 'successor' })
  const observer = new DaemonClient(options)
  try {
    await incumbent.start()
    registerDeferredDaemonProviderInitializer((ctx) => initDaemonPtyProvider(ctx.signal, ctx))
    const diskPreview = deferredDaemonPreviewToken()
    const result = await restartDaemon()
    expect(result).toMatchObject({ killedCount: 0, adopted: { launchNonce: 'found' } })
    expect(resolveDaemonPreviewNonce(diskPreview)).toBe(diskPreview)
    await expect(restartDaemon()).resolves.toMatchObject({ adopted: { launchNonce: 'found' } })
    expect(getLocalPtyProvider()).toBe(getDaemonProvider())
    await incumbent.shutdown()
    await successor.start()
    await observer.ensureConnected()
    await expect(restartDaemon({ confirmedDaemon: result.adopted })).rejects.toThrow(
      'different daemon'
    )
    await shutdownDaemon()
    await expect(observer.request('listSessions', undefined)).resolves.toMatchObject({
      sessions: []
    })
  } finally {
    observer.disconnect()
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await incumbent.shutdown()
    await successor.shutdown()
  }
})

it.skipIf(process.platform === 'win32')(
  'keeps an undiscovered relay alive until both starts are approved',
  async () => {
    const fallback = getLocalPtyProvider()
    const dir = getDaemonRuntimeDir()
    const relayDir = relayRuntimeDirFor(dir)
    await mkdir(relayDir, { recursive: true, mode: 0o700 })
    const relayOptions = {
      socketPath: getDaemonSocketPath(relayDir),
      tokenPath: getDaemonTokenPath(relayDir),
      pidPath: getDaemonPidPath(relayDir),
      launchNonce: 'relay'
    }
    const relay = new DaemonRelayServer(relayOptions)
    const observer = new DaemonClient(relayOptions)
    const primary = new DaemonServer({
      socketPath: getDaemonSocketPath(dir),
      tokenPath: getDaemonTokenPath(dir),
      pidPath: getDaemonPidPath(dir),
      launchNonce: 'primary',
      hostTerminalLedgerDir: join(dir, 'terminals'),
      spawnSubprocess: () => {
        throw new Error('Unexpected session')
      },
      ptySpawnHealthCheck: async () => {}
    })
    try {
      await primary.start()
      await relay.start()
      await observer.ensureConnected()
      registerDeferredDaemonProviderInitializer((ctx) => initDaemonPtyProvider(ctx.signal, ctx))
      const result = await restartDaemon()
      expect(result).toMatchObject({
        killedCount: 0,
        adopted: { launchNonce: 'primary' },
        adoptedRelay: { launchNonce: 'relay' }
      })
      await expect(restartDaemon({ confirmedDaemon: result.adopted })).rejects.toThrow(
        'relay changed'
      )
      await expect(cleanupCurrentProtocolRelayDaemon(dir, () => false, null)).resolves.toEqual({
        killedCount: 0,
        failure: 'stale'
      })
      await expect(observer.request('listSessions', undefined)).resolves.toMatchObject({
        sessions: []
      })
      const provider = getDaemonProvider()
      const retry = await restartDaemon({ relayOnly: true })
      expect(retry).toMatchObject({
        status: 'confirmation-required',
        adoptedRelay: { launchNonce: 'relay' }
      })
      if (retry.status !== 'confirmation-required') {
        throw new Error('Expected a relay confirmation')
      }
      await expect(
        restartDaemon({ relayOnly: true, confirmedRelay: retry.adoptedRelay })
      ).resolves.toMatchObject({ status: 'restarted' })
      expect(getDaemonProvider()).toBe(provider)
    } finally {
      observer.disconnect()
      await shutdownDaemon()
      setLocalPtyProvider(fallback)
      await relay.shutdown()
      await primary.shutdown()
    }
  }
)

it('requires confirmation when a restart joins startup after a live session import', async () => {
  const fallback = getLocalPtyProvider()
  const servers: DaemonServer[] = []
  const launch = vi
    .spyOn(launcher, 'createOutOfProcessLauncher')
    .mockImplementation((dir) => async ({ socketPath, tokenPath, pidPath, launchNonce }) => {
      const server = new DaemonServer({
        socketPath,
        tokenPath,
        pidPath,
        launchNonce,
        hostTerminalLedgerDir: join(dir, 'terminals'),
        spawnSubprocess: () => {
          throw new Error('Unexpected session')
        },
        ptySpawnHealthCheck: async () => {}
      })
      servers.push(server)
      await server.start()
      return { launchNonce, inheritedSessions: true, shutdown: () => server.shutdown() }
    })
  try {
    registerDeferredDaemonProviderInitializer((ctx) => initDaemonPtyProvider(ctx.signal, ctx))
    const startup = ensureDaemonPtyProviderInitialized()
    const restart = restartDaemon()
    await startup
    const result = await restart
    expect(result.status).toBe('confirmation-required')
    await expect(restartDaemon()).resolves.toMatchObject({
      status: 'confirmation-required',
      adopted: result.adopted
    })
  } finally {
    launch.mockRestore()
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
  }
})

it.each(['failed', 'timed out'])(
  'restarts into a daemon after the startup launch %s, and a second failure ends no local terminal',
  async (startup) => {
    const localTerminals = new Set(['local-terminal'])
    using _list = vi
      .spyOn(LocalPtyProvider.prototype, 'listProcesses')
      .mockImplementation(async () => [...localTerminals].map((id) => ({ id, cwd: '', title: '' })))
    using _stop = vi
      .spyOn(LocalPtyProvider.prototype, 'shutdown')
      .mockImplementation(async (id) => void localTerminals.delete(id))
    using _inProcess = vi
      .spyOn(inProcessSessions, 'hasInProcessTerminalSessions')
      .mockImplementation(() => localTerminals.size > 0)
    const fallback = getLocalPtyProvider()
    const servers: DaemonServer[] = []
    const held = Promise.withResolvers<void>()
    let failing = true
    let launches = 0
    using _launch = vi
      .spyOn(launcher, 'createOutOfProcessLauncher')
      .mockImplementation(() => async ({ launchNonce }) => {
        launches += 1
        if (failing) {
          await held.promise
          throw new Error('daemon did not start')
        }
        await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
        return { launchNonce, shutdown: () => servers.at(-1)!.shutdown() }
      })
    let listSessions = async (): Promise<unknown> => null
    registerDaemonManagementHandlers({
      handle: (channel, handler: (...args: never[]) => unknown) => {
        if (channel === 'pty:management:listSessions') {
          listSessions = async () => Reflect.apply(handler, undefined, [])
        }
      }
    })
    const abort = new AbortController()
    const start = withManualRetry(
      (ctx) => initDaemonPtyProvider(ctx.signal, ctx),
      (signal) => initDaemonPtyProvider(signal)
    )(abort.signal)
    const startFailed = expect(start).rejects.toThrow('daemon did not start')
    try {
      await vi.waitFor(() => expect(launches).toBe(1))
      if (startup === 'timed out') {
        abort.abort()
        expect(await listSessions()).toMatchObject({ degraded: true })
        // The late launch still holds the endpoint, so a retry must wait for it.
        expect(await waitForDrainingDaemonInits(1)).toBe(false)
      }
      held.resolve()
      await startFailed
      await expect(restartDaemon()).rejects.toThrow('daemon did not start')
      expect(localTerminals.size).toBe(1)
      expect(await listSessions()).toMatchObject({ degraded: true })
      // New terminals open in the app at once instead of waiting for another launch.
      expect(createLocalPtyStartupPromises().getLocalPtyStartupPromise()).toBeUndefined()

      failing = false
      await expect(restartDaemon()).resolves.toEqual({ status: 'restarted', killedCount: 1 })
      expect(localTerminals.size).toBe(0)
      expect(await listSessions()).toMatchObject({ degraded: false })
      expect(getLocalPtyProvider()).toBe(getDaemonProvider())
    } finally {
      held.resolve()
      await shutdownDaemon()
      setLocalPtyProvider(fallback)
      await Promise.all(servers.map((server) => server.shutdown()))
    }
  }
)

it('answers a restart asked for during the startup launch once that launch ended', async () => {
  const fallback = getLocalPtyProvider()
  const servers: DaemonServer[] = []
  const reached = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const launch = vi
    .spyOn(launcher, 'createOutOfProcessLauncher')
    .mockImplementation(() => async ({ launchNonce }) => {
      reached.resolve()
      await gate.promise
      await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
      return { launchNonce, inheritedSessions: true, shutdown: () => servers.at(-1)!.shutdown() }
    })
  const failed = { success: false, reason: 'failed' }
  using _errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await expect(createDaemonRestartHandler(async () => {})(null)).resolves.toEqual(failed)

    const startup = initDaemonPtyProvider()
    await reached.promise
    const settled = Promise.withResolvers<void>()
    const restart = createDaemonRestartHandler(() => settled.promise)
    const first = restart(null)
    gate.resolve()
    await startup
    const second = restart(null)
    settled.resolve()
    const answer = await first
    expect(answer).toMatchObject({ reason: 'confirmation-required' })
    expect(await second).toBe(answer)
  } finally {
    gate.resolve()
    launch.mockRestore()
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
  }
})

it.each([
  ['silent', 'createServer(() => {}).listen(process.argv[2], ready)'],
  ['unreachable', 'createServer(() => {}).listen(0, ready)'],
  ['non-accepting', 'createServer(() => {}).listen(process.argv[2], ready)', true]
])(
  'asks before replacing a %s daemon that startup kept, then replaces it',
  async (_, listen, holdsConnects = false) => {
    const fallback = getLocalPtyProvider()
    const dir = getDaemonRuntimeDir()
    const servers: DaemonServer[] = []
    const launchNonce = 'silent'
    await rm(getDaemonSocketPath(dir), { force: true })
    // ast-grep-ignore: test-no-wall-clock -- must match the real start time of the process below
    const startedAtMs = Date.now()
    const silent = spawn(
      process.execPath,
      [
        '-e',
        `const ready = () => console.log('ready'); require('node:net').${listen}`,
        'daemon-entry',
        getDaemonSocketPath(dir),
        getDaemonTokenPath(dir),
        '--launch-nonce',
        launchNonce
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
    // The exit event can trail the exit, so ask the system.
    const isRunning = () => {
      try {
        return process.kill(silent.pid!, 0)
      } catch {
        return false
      }
    }
    const connect = Socket.prototype.connect
    // Like a Windows pipe without a free instance: the connect neither succeeds nor fails.
    using _connects = vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
      this: Socket,
      ...args: unknown[]
    ) {
      const isHeld =
        holdsConnects &&
        JSON.stringify(args).includes(JSON.stringify(getDaemonSocketPath(dir))) &&
        isRunning()
      return isHeld ? this : Reflect.apply(connect, this, args)
    })
    using _launch = vi
      .spyOn(launcher, 'createOutOfProcessLauncher')
      .mockImplementation(() => async ({ launchNonce: next, restartOwner }) => {
        // Only a confirmed owner lets the real preflight end a live daemon.
        if (isRunning() && restartOwner?.launchNonce === launchNonce) {
          silent.kill('SIGKILL')
          await once(silent, 'exit')
        }
        if (isRunning()) {
          throw new DaemonEndpointOwnershipError('The running daemon did not answer')
        }
        await serveDaemon(servers, PROTOCOL_VERSION, next!)
        return { launchNonce: next, shutdown: () => servers.at(-1)!.shutdown() }
      })
    try {
      await once(silent.stdout, 'data')
      await writeFile(getDaemonTokenPath(dir), 'token', { mode: 0o600 })
      await writeFile(
        getDaemonPidPath(dir),
        JSON.stringify({ pid: silent.pid, startedAtMs, launchNonce })
      )
      registerDeferredDaemonProviderInitializer((ctx) => initDaemonPtyProvider(ctx.signal, ctx))
      const asked = await restartDaemon()
      expect(asked).toMatchObject({ status: 'confirmation-required', adopted: { launchNonce } })
      expect(isRunning()).toBe(true)

      await expect(restartDaemon({ confirmedDaemon: asked.adopted })).resolves.toMatchObject({
        status: 'restarted'
      })
      expect(isRunning()).toBe(false)
      expect(getLocalPtyProvider()).toBe(getDaemonProvider())
    } finally {
      silent.kill('SIGKILL')
      await shutdownDaemon()
      setLocalPtyProvider(fallback)
      await Promise.all(servers.map((server) => server.shutdown()))
    }
  },
  60_000
)

async function serveDaemon(
  servers: DaemonServer[],
  protocolVersion: number,
  launchNonce: string
): Promise<void> {
  const dir = getDaemonRuntimeDir()
  const server = new DaemonServer({
    protocolVersion,
    socketPath: getDaemonSocketPath(dir, protocolVersion),
    tokenPath: getDaemonTokenPath(dir, protocolVersion),
    pidPath: getDaemonPidPath(dir, protocolVersion),
    launchNonce,
    hostTerminalLedgerDir: join(dir, `terminals-${protocolVersion}`),
    spawnSubprocess: () => createRecordingMockSubprocess(),
    ptySpawnHealthCheck: async () => {}
  })
  servers.push(server)
  await server.start()
}

it.runIf(process.platform === 'win32')(
  'replaces only the exited current start when a legacy client refused the same idle stop',
  async () => {
    const fallback = getLocalPtyProvider()
    const dir = getDaemonRuntimeDir()
    const servers: DaemonServer[] = []
    const birth = vi.spyOn(windowsProcesses, 'readWindowsProcessCreationTime').mockReturnValue(100)
    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async ({ launchNonce }) => {
        await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
        return { launchNonce, shutdown: () => servers.at(-1)!.shutdown() }
      }
    })
    const older = {
      protocolVersion: PROTOCOL_VERSION - 1,
      socketPath: getDaemonSocketPath(dir, PROTOCOL_VERSION - 1),
      tokenPath: getDaemonTokenPath(dir, PROTOCOL_VERSION - 1)
    }
    const observer = new DaemonClient(older)
    const second = new DaemonClient(spawner.endpoint)
    const untrack = trackManagedProviderRelayOwnership()
    try {
      await serveDaemon(servers, PROTOCOL_VERSION, 'primary')
      await serveDaemon(servers, older.protocolVersion, 'older')
      await observer.ensureConnected()
      const current = new DaemonPtyAdapter(spawner.endpoint)
      const legacy = new DaemonPtyAdapter(older)
      const router = new DaemonPtyRouter({ current, legacy: [legacy] })
      installDaemonProvider(spawner, router)
      await Promise.all([current.establishLifecycleLease(), legacy.establishLifecycleLease()])
      const owner = current.getDaemonIdentity()!
      const recovery = captureWindowsIdleStop()!
      const client = current.getProviderRelayClient()!
      await second.ensureConnected()
      await expect(second.request('listSessions', undefined)).resolves.toMatchObject({
        sessions: [],
        liveRelays: 0
      })
      const replies: unknown[] = []
      const request = client.request.bind(client)
      vi.spyOn(client, 'request').mockImplementation(async (type, ...args) => {
        const result = await request(type, ...args)
        if (type === 'shutdownIfIdle') {
          replies.push(result)
          throw new Error('lost retirement reply')
        }
        return result
      })
      await expect(current.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
      expect(replies).toEqual([{ retiring: false }])
      current.releaseIdleRetirementFence()
      expect(current.isIdleRetirementAdmissionClosed()).toBe(true)
      await expect(recovery.recover(1_000)).resolves.toBe(true)
      expect(current.isIdleRetirementAdmissionClosed()).toBe(false)
      const generation = client.getAuthenticatedConnectionGeneration()
      const inventory = current.listSessionsAndRelays
      vi.spyOn(current, 'listSessionsAndRelays').mockImplementationOnce(async () => {
        client.disconnect()
        await current.establishLifecycleLease()
        expect(client.getAuthenticatedConnectionGeneration()).not.toBe(generation)
        second.disconnect()
        return inventory()
      })
      beginProviderRelaySpawn(owner.launchNonce)(true)
      beginProviderRelaySpawn('unrelated')(true)
      expect((await router.requestIdleRetirement()).state).toBe('unverifiable')
      expect(providerRelayStartsCovered(new Set(['unrelated']))).toBe(false)
      router.releaseIdleRetirementFence()
      expect(replies).toEqual([{ retiring: false }, { retiring: true }])
      const pending = recovery.recover(1_000)
      expect(getDaemonProvider()).toBe(router)
      expect(current.isIdleRetirementAdmissionClosed()).toBe(true)
      await servers[0].shutdown()
      birth.mockReturnValue(200)
      expect(await pending).toBe(true)
      expect(providerRelayStartsCovered(new Set(['unrelated']))).toBe(true)
      expect(providerRelayStartsCovered(new Set())).toBe(false)
      expect(isDaemonIncarnationProvenStopped(spawner, owner)).toBe(true)
      const next = getDaemonProvider()
      expect(next instanceof DaemonPtyRouter && next.getLegacyAdapters()).toEqual([legacy])
      await expect(recovery.recover(1_000)).resolves.toBe(false)
      expect(getDaemonProvider()).toBe(next)
      await expect(observer.request('listSessions', undefined)).resolves.toMatchObject({
        sessions: []
      })
    } finally {
      untrack()
      second.disconnect()
      observer.disconnect()
      birth.mockRestore()
      await shutdownDaemon()
      setLocalPtyProvider(fallback)
      await Promise.all(servers.map((server) => server.shutdown()))
    }
  }
)

it('keeps an older daemon terminal attached when the current daemon fails to start', async () => {
  const fallback = getLocalPtyProvider()
  const dir = getDaemonRuntimeDir()
  const servers: DaemonServer[] = []
  let failing = true
  const launch = vi
    .spyOn(launcher, 'createOutOfProcessLauncher')
    .mockImplementation(() => async ({ launchNonce }) => {
      if (failing) {
        throw new Error('protocol-mismatch')
      }
      await serveDaemon(servers, PROTOCOL_VERSION, launchNonce!)
      return { launchNonce, inheritedSessions: true, shutdown: () => servers.at(-1)!.shutdown() }
    })
  const session = { sessionId: 'older-session', cols: 80, rows: 24 }
  const client = new DaemonClient({
    protocolVersion: PROTOCOL_VERSION - 1,
    socketPath: getDaemonSocketPath(dir, PROTOCOL_VERSION - 1),
    tokenPath: getDaemonTokenPath(dir, PROTOCOL_VERSION - 1)
  })
  const failures: unknown[] = []
  const onOnlyOlderDaemonsAdopted = (error: unknown) => void failures.push(error)
  try {
    await expect(initDaemonPtyProvider(undefined, { onOnlyOlderDaemonsAdopted })).rejects.toThrow(
      'protocol-mismatch'
    )
    await serveDaemon(servers, PROTOCOL_VERSION - 1, 'older')
    await client.ensureConnected()
    await client.request('createOrAttach', session)

    await initDaemonPtyProvider(undefined, { onOnlyOlderDaemonsAdopted })
    expect(failures).toEqual([new Error('protocol-mismatch')])
    const provider = getDaemonProvider()
    if (!(provider instanceof DegradedDaemonPtyProvider)) {
      throw new Error('Expected the older daemon to be adopted alone')
    }
    await expect(provider.spawn({ ...session, attachOnly: true })).resolves.toMatchObject({
      id: 'older-session',
      isReattach: true
    })
    // The daemon that never answered may run others: this list must not authorize cleanup.
    await expect(listLiveDaemonPtyIds()).resolves.toBeNull()

    failing = false
    await expect(restartDaemon()).resolves.toMatchObject({ status: 'confirmation-required' })
    await expect(provider.recoverFreshSpawnRouting()).resolves.toBe(true)
    await expect(listLiveDaemonPtyIds()).resolves.toEqual(['older-session'])
  } finally {
    client.disconnect()
    launch.mockRestore()
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
  }
})

function reconcileMissingWorker(provider: IPtyProvider) {
  const exitProof = new WorkerTerminalProcessExitProof({
    getOrchestrationDb: () => null,
    getController: () => ({
      listLocalProcessesForExitProof: () =>
        listLocalProcessesForExitProofFromRuntimeController(
          { getLocalPtyProviderStartupPromise: () => undefined },
          () => provider
        )
    })
  })
  const unexpected = (): never => {
    throw new Error('Unexpected adoption')
  }
  const recovery = new RuntimeLegacyWorkerTerminalRecoveryController({
    preparePlan: () =>
      planLegacyWorkerTerminalRecovery([
        {
          dispatch_id: 'dispatch',
          task_id: 'task',
          dispatch_status: 'dispatched',
          contract_version: 1,
          assignee_handle: 'term_worker',
          assignee_pane_key: 'tab:11111111-1111-4111-8111-111111111111',
          process_incarnation: 'worker-pty:incarnation',
          worker_state: 'ready',
          worktree_id: 'repo::/removed',
          agent_terminal_handle: 'term_worker'
        }
      ]),
    resolveWorkspace: async () => {
      throw Object.assign(new Error('removed'), { code: 'selector_not_found' })
    },
    refreshInventory: async () => {
      const ids = new Set((await provider.listProcesses()).map((row) => row.id))
      return {
        livePtyIds: ids,
        allLivePtyIds: ids,
        terminalIdentityByPtyId: new Map(),
        queriedHostIds: new Set([LOCAL_EXECUTION_HOST_ID])
      }
    },
    runMutation: (_worktreeId, operation) => operation(),
    getActivation: unexpected,
    hasExactPersistedSurface: unexpected,
    hasExactSurface: unexpected,
    adopt: unexpected,
    getRendererEpoch: unexpected,
    reveal: unexpected,
    onPtyExit: unexpected,
    persist: async (resolutions) =>
      new Set(resolutions.map(({ candidate }) => candidate.dispatchId)),
    rollback: () => {},
    reconcileMissing: () => true,
    notifyResolution: () => {},
    canRecoverPersistentLocalPtys,
    listLocalForExitProof: async () => exitProof.listHostInventory(LOCAL_EXECUTION_HOST_ID),
    isLocalExitProven: (incarnation) => exitProof.isLocalExitProven(incarnation),
    hasRequestedReleases: () => false,
    reconcileRequestedReleases: async () => {},
    reconcile: unexpected,
    updateRetry: () => {}
  })
  return recovery.reconcile()
}

it('keeps a worker whose daemon still runs while only older daemons are adopted', async () => {
  const fallback = getLocalPtyProvider()
  const dir = getDaemonRuntimeDir()
  const pidPath = getDaemonPidPath(dir)
  const servers: DaemonServer[] = []
  using _launch = vi.spyOn(launcher, 'createOutOfProcessLauncher').mockReturnValue(async () => {
    throw new Error('protocol-mismatch')
  })
  const client = new DaemonClient({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir)
  })
  try {
    await serveDaemon(servers, PROTOCOL_VERSION - 1, 'older')
    await serveDaemon(servers, PROTOCOL_VERSION, 'unreachable')
    // A daemon process writes its own record; an in-process server does not.
    await writeFile(pidPath, JSON.stringify({ pid: process.pid }))
    await client.ensureConnected()
    await client.request('createOrAttach', { sessionId: 'worker-pty', cols: 80, rows: 24 })
    await initDaemonPtyProvider(undefined, { onOnlyOlderDaemonsAdopted: () => {} })
    const provider = getDaemonProvider()!
    await expect(reconcileMissingWorker(provider)).resolves.toEqual({
      adoptedDispatchIds: [],
      exitedDispatchIds: [],
      deferredDispatchIds: ['dispatch']
    })
    await expect(client.request('listSessions', undefined)).resolves.toMatchObject({
      sessions: [{ sessionId: 'worker-pty', isAlive: true }]
    })
  } finally {
    client.disconnect()
    // The record names this process, so nothing may act on it during teardown.
    await rm(pidPath, { force: true })
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
  }
})

it('settles a missing worker while the daemon start is deferred and no daemon runs', async () => {
  registerDeferredDaemonProviderInitializer(async () => {
    throw new Error('Unexpected daemon start')
  })
  try {
    await expect(reconcileMissingWorker(getLocalPtyProvider())).resolves.toEqual({
      adoptedDispatchIds: [],
      exitedDispatchIds: ['dispatch'],
      deferredDispatchIds: []
    })
  } finally {
    await shutdownDaemon()
  }
})

it.skipIf(process.platform === 'win32')(
  'connects on first start when the runtime dir filesystem refuses socket binds (#63885)',
  async () => {
    const fallback = getLocalPtyProvider()
    const dir = getDaemonRuntimeDir()
    const preferred = getDaemonSocketPath(dir)
    const listen = Server.prototype.listen
    // No test filesystem refuses AF_UNIX binds, so only the syscall result is faked.
    using _listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
      this: Server,
      ...args
    ) {
      if (!String(args[0]).startsWith(`${dir}/`)) {
        return Reflect.apply(listen, this, args)
      }
      const refused = Object.assign(new Error('listen ENOTSUP'), {
        code: 'ENOTSUP',
        syscall: 'listen'
      })
      process.nextTick(() => this.emit('error', refused))
      return this
    })
    // The real launcher forks, which would escape the faked bind.
    using _launcher = vi
      .spyOn(launcher, 'createOutOfProcessLauncher')
      .mockReturnValue(async ({ socketPath, tokenPath }) => {
        ensureDaemonSocketDir(socketPath)
        const daemon = await startDaemon({
          socketPath,
          tokenPath,
          spawnSubprocess: () => {
            throw new Error('Unexpected session')
          }
        })
        return { shutdown: () => daemon.shutdown() }
      })
    try {
      await initDaemonPtyProvider()
      expect(preferred.startsWith(`${dir}/`)).toBe(true)
      expect(getDaemonSocketPath(dir)).toMatch(/^\/tmp\/\.orca-daemon-/)
      await expect(listLiveDaemonPtyIds()).resolves.toEqual([])

      // A later app start holds nothing in memory and has only the marker to go on.
      const marker = join(dir, SOCKET_BIND_REFUSED_MARKER)
      await rename(marker, `${marker}.aside`)
      await loadDaemonSocketBindRefusal(dir)
      await rename(`${marker}.aside`, marker)
      await expect(hasLiveOrUnprovenDaemonInDir(dir)).resolves.toBe(true)
    } finally {
      const relocated = getDaemonSocketPath(dir)
      await shutdownDaemon()
      setLocalPtyProvider(fallback)
      await rm(join(dir, SOCKET_BIND_REFUSED_MARKER), { force: true })
      await loadDaemonSocketBindRefusal(dir)
      await rm(dirname(relocated), { recursive: true, force: true })
    }
  }
)
