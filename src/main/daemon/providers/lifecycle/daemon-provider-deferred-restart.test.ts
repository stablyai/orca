import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import * as systemBoot from '../../../system/system-boot'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import {
  prepareDaemonReplacement,
  reclaimPreviousBootDaemonPid
} from '../../launch/daemon-replacement-preflight'
import * as retiredMac from '../../executable-host/macos/macos-retired-primary'
import * as launcher from '../../launch/daemon-out-of-process-launcher'
import { getDaemonRuntimeDir } from '../../launch/daemon-launch-paths'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { DaemonClient } from '../../transport/client/daemon-client'
import { relayRuntimeDirFor } from '../../provider-relay/lazy-relay-daemon-host'
import { DaemonRelayServer } from '../../server/daemon-relay-server'
import { deferredDaemonPreviewToken, resolveDaemonPreviewNonce } from './daemon-deferred-preview'
import { DaemonServer } from '../../server/daemon-server'
import { initDaemonPtyProvider } from './daemon-provider-init'
import { cleanupCurrentProtocolRelayDaemon } from './daemon-provider-deferred-restart'
import { restartDaemon } from './daemon-provider-restart'
import {
  canStartDeferredDaemonForManualRestart,
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  registerDeferredDaemonProviderInitializer,
  shutdownDaemon
} from './daemon-provider-state'

it('preserves a live PID record when another cleanup briefly holds it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'topo-restart-'))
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
  const runtimeDir = await mkdtemp(join(tmpdir(), 'topo-restart-'))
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
  const dir = await mkdtemp(join(tmpdir(), 'topo-restart-'))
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

it('keeps local shells on the fallback until a deferred restart passes PTY health', async () => {
  const fallback = getLocalPtyProvider()
  const checking = Promise.withResolvers<void>()
  const health = Promise.withResolvers<void>()
  const servers: DaemonServer[] = []
  const launch = vi
    .spyOn(launcher, 'createOutOfProcessLauncher')
    .mockImplementation((dir) => async (socketPath, tokenPath, pidPath, launchNonce) => {
      const first = servers.length === 0
      const server = new DaemonServer({
        socketPath,
        tokenPath,
        pidPath,
        launchNonce,
        hostTerminalLedgerDir: join(dir, 'terminals'),
        spawnSubprocess: () => {
          throw new Error('Unexpected session')
        },
        ptySpawnHealthCheck: async () => {
          if (first) {
            checking.resolve()
            await health.promise
          }
        }
      })
      servers.push(server)
      await server.start()
      return { launchNonce, shutdown: () => server.shutdown() }
    })
  try {
    registerDeferredDaemonProviderInitializer((ctx) => initDaemonPtyProvider(ctx.signal, ctx))
    const diskPreview = deferredDaemonPreviewToken()
    const restart = restartDaemon()
    const demand = ensureDaemonPtyProviderInitialized()
    await Promise.race([checking.promise, restart])
    expect(getDaemonProvider()).toBeNull()
    expect(getLocalPtyProvider()).toBe(fallback)
    health.reject(new Error('PTY unavailable'))
    await expect(restart).rejects.toThrow('PTY unavailable')
    expect(await demand).toBeNull()
    expect(getDaemonProvider()).toBeNull()
    expect(getLocalPtyProvider()).toBe(fallback)
    expect(canStartDeferredDaemonForManualRestart()).toBe(true)
    await restartDaemon()
    expect(resolveDaemonPreviewNonce(diskPreview)).toBe(diskPreview)
    expect(getLocalPtyProvider()).toBe(getDaemonProvider())
  } finally {
    health.resolve()
    launch.mockRestore()
    await shutdownDaemon()
    setLocalPtyProvider(fallback)
    await Promise.all(servers.map((server) => server.shutdown()))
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
    .mockImplementation((dir) => async (socketPath, tokenPath, pidPath, launchNonce) => {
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

it('rejects a changed handover start before recovering any confirmed launchd jobs', async () => {
  const owner = { pid: 900, startedAtMs: 1700000000000, launchNonce: 'retired' }
  const retired = [
    { protocol: 68, suffix: undefined, owner },
    {
      protocol: 74,
      suffix: 'primary-ho' as const,
      owner: { ...owner, pid: 901, launchNonce: 'standby' }
    }
  ]
  const discovery = vi.spyOn(retiredMac, 'discoverRetiredMacPrimaries').mockResolvedValue(retired)
  try {
    registerDeferredDaemonProviderInitializer(async () => {
      throw new Error('Unexpected launch')
    })
    const result = await restartDaemon()
    if (result.status !== 'confirmation-required') {
      throw new Error('Expected retired launchd job confirmation')
    }
    expect(result.retired).toEqual(retired)
    expect(result.adopted).toBeUndefined()
    discovery.mockResolvedValue([
      retired[0],
      { ...retired[1], owner: { ...retired[1].owner, startedAtMs: 1700000001000 } }
    ])
    await expect(restartDaemon({ confirmedRetired: result.retired })).rejects.toThrow(
      'changed before restart'
    )
    expect(getDaemonProvider()).toBeNull()
  } finally {
    discovery.mockRestore()
    await shutdownDaemon()
  }
})
