import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { daemonRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath, getDaemonTokenPath } from '../launch/daemon-spawner'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../protocol/daemon-protocol-version'
import {
  DrainedLegacyRetirementMonitor,
  LEGACY_RELAY_RECHECK_MS
} from '../providers/routing/daemon-legacy-idle-retirement'
import { disconnectAndStopLocalTerminalDaemons } from '../launch/complete-quit-daemon-stop'
import { DaemonRelayServer } from '../server/daemon-relay-server'
import {
  adoptExistingLazyRelayClients,
  ensureLazyRelayClient,
  relayRuntimeDirFor,
  shutdownLazyRelayClient
} from './lazy-relay-daemon-host'

const describeUnix = process.platform === 'win32' ? describe.skip : describe
const PREVIOUS_PROTOCOL_VERSION = PREVIOUS_DAEMON_PROTOCOL_VERSIONS.at(-1)!

function parseClientMessage(line: string): { type?: string; id?: number | string } | null {
  const parsed: unknown = JSON.parse(line)
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const type = 'type' in parsed && typeof parsed.type === 'string' ? parsed.type : undefined
  const id =
    'id' in parsed && (typeof parsed.id === 'number' || typeof parsed.id === 'string')
      ? parsed.id
      : undefined
  return { type, id }
}

async function startFakeRelayServer(
  socketPath: string,
  tokenPath: string,
  options: {
    protocolVersion?: number
    launchNonce?: string
    sessions?: () => { id: string; isAlive: boolean }[]
    liveRelays?: () => number
    omitLiveRelaysField?: boolean
    failListSessionsOnce?: boolean
    onShutdownIfIdle?: () => boolean
    onShutdown?: () => void
  } = {}
): Promise<{
  close: () => Promise<void>
  destroyAllSockets: () => void
  shutdownIfIdleCalls: () => number
  listSessionsCalls: () => number
}> {
  await writeFile(tokenPath, 'test-relay-token', { mode: 0o600 })
  const startedAtMs = 1_700_000_000_000
  const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION
  const launchNonce = options.launchNonce ?? `relay-nonce-v${protocolVersion}`
  const sockets = new Set<net.Socket>()
  let shutdownIfIdleCount = 0
  let listSessionsCount = 0
  let failListSessionsOnce = options.failListSessionsOnce === true
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let idx = buffer.indexOf('\n')
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line) {
          const msg = parseClientMessage(line)
          if (msg?.type === 'hello') {
            socket.write(
              `${JSON.stringify({
                type: 'hello',
                ok: true,
                protocolVersion,
                daemonIdentity: {
                  pid: process.pid,
                  startedAtMs,
                  launchNonce,
                  providerRelay: true,
                  providerSpawn: true
                }
              })}\n`
            )
          } else if (msg?.type === 'listSessions' && msg.id !== undefined) {
            listSessionsCount += 1
            if (failListSessionsOnce) {
              failListSessionsOnce = false
              socket.write(
                `${JSON.stringify({ id: msg.id, ok: false, error: 'transient listSessions error' })}\n`
              )
            } else {
              const sessions = options.sessions?.() ?? []
              const liveRelays = options.liveRelays?.() ?? 0
              socket.write(
                `${JSON.stringify({
                  id: msg.id,
                  ok: true,
                  payload: options.omitLiveRelaysField
                    ? { sessions }
                    : { sessions, liveRelays, runningRelays: liveRelays }
                })}\n`
              )
            }
          } else if (msg?.type === 'shutdownIfIdle' && msg.id !== undefined) {
            shutdownIfIdleCount += 1
            const retiring = options.onShutdownIfIdle
              ? options.onShutdownIfIdle()
              : (options.liveRelays?.() ?? 0) === 0
            socket.write(`${JSON.stringify({ id: msg.id, ok: true, payload: { retiring } })}\n`)
          } else if (msg?.type === 'shutdown' && msg.id !== undefined) {
            options.onShutdown?.()
            socket.write(`${JSON.stringify({ id: msg.id, ok: true, payload: {} })}\n`)
          } else if (msg?.id !== undefined) {
            socket.write(`${JSON.stringify({ id: msg.id, ok: true, payload: {} })}\n`)
          }
        }
        idx = buffer.indexOf('\n')
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => resolve())
  })
  return {
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy()
        }
        server.close(() => resolve())
      }),
    destroyAllSockets: () => {
      for (const socket of sockets) {
        socket.destroy()
      }
    },
    shutdownIfIdleCalls: () => shutdownIfIdleCount,
    listSessionsCalls: () => listSessionsCount
  }
}

describeUnix('lazy-relay-daemon-host', () => {
  const tempDirs: string[] = []
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    vi.useRealTimers()
    await shutdownLazyRelayClient({ killDaemon: true })
    await Promise.all(closers.splice(0).map((close) => close()))
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('creates <runtimeDir>/relay before launching, adopts current + legacy relays without spawning, and disconnects all on shutdown', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-'))
    tempDirs.push(primaryDir)
    const relayDir = relayRuntimeDirFor(primaryDir)

    const client = await ensureLazyRelayClient(primaryDir, () => async (socketPath, tokenPath) => {
      // Directory must already exist when the launcher runs.
      const dirStat = await stat(relayDir)
      expect(dirStat.isDirectory()).toBe(true)
      const srv = await startFakeRelayServer(socketPath, tokenPath)
      closers.push(srv.close)
      return { shutdown: srv.close }
    })

    expect(client?.getDaemonIdentity()?.providerRelay).toBe(true)
    expect(client?.getDaemonIdentity()?.providerSpawn).toBe(true)

    // Start an older-protocol relay host holding a live relay in <runtimeDir>/relay/.
    const legacySrv = await startFakeRelayServer(
      getDaemonSocketPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      getDaemonTokenPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      { protocolVersion: PREVIOUS_PROTOCOL_VERSION, liveRelays: () => 1 }
    )
    closers.push(legacySrv.close)

    // Detach without killing, then verify adoption reconnects both current and legacy relay hosts.
    await shutdownLazyRelayClient({ killDaemon: false })
    const adopted = await adoptExistingLazyRelayClients(primaryDir)
    expect(adopted.map((c) => c.protocolVersion)).toEqual([
      PROTOCOL_VERSION,
      PREVIOUS_PROTOCOL_VERSION
    ])
    expect(adopted.every((c) => c.getDaemonIdentity()?.providerRelay === true)).toBe(true)

    // Shutdown disconnects every adopted client (current and legacy) and returns the current one.
    await expect(shutdownLazyRelayClient({ killDaemon: false })).resolves.toBe(adopted[0])
    expect(adopted.every((c) => !c.isConnected())).toBe(true)
  })

  it('reconnects after a cached current relay client disconnects instead of returning a disconnected client', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-reconnect-'))
    tempDirs.push(primaryDir)
    let launchCount = 0

    const first = await ensureLazyRelayClient(primaryDir, () => async (socketPath, tokenPath) => {
      launchCount += 1
      const srv = await startFakeRelayServer(socketPath, tokenPath)
      closers.push(srv.close)
      return { shutdown: srv.close }
    })
    expect(first?.isConnected()).toBe(true)
    expect(launchCount).toBe(1)

    first!.disconnect()
    expect(first!.isConnected()).toBe(false)

    const second = await ensureLazyRelayClient(primaryDir, () => async () => {
      launchCount += 1
      return { shutdown: async () => {} }
    })
    expect(second).not.toBe(first)
    expect(second?.isConnected()).toBe(true)
    expect(launchCount).toBe(2)
  })

  it('retires a drained older-protocol relay host without touching a current-protocol one', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-retire-'))
    tempDirs.push(primaryDir)
    const relayDir = relayRuntimeDirFor(primaryDir)
    await mkdir(relayDir, { recursive: true, mode: 0o700 })

    const currentSrv = await startFakeRelayServer(
      getDaemonSocketPath(relayDir, PROTOCOL_VERSION),
      getDaemonTokenPath(relayDir, PROTOCOL_VERSION),
      { protocolVersion: PROTOCOL_VERSION, liveRelays: () => 0 }
    )
    closers.push(currentSrv.close)

    const legacySrv = await startFakeRelayServer(
      getDaemonSocketPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      getDaemonTokenPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      { protocolVersion: PREVIOUS_PROTOCOL_VERSION, liveRelays: () => 0 }
    )
    closers.push(legacySrv.close)

    const adopted = await adoptExistingLazyRelayClients(primaryDir)
    const legacyClient = adopted.find((c) => c.protocolVersion === PREVIOUS_PROTOCOL_VERSION)
    const currentClient = adopted.find((c) => c.protocolVersion === PROTOCOL_VERSION)
    expect(currentClient?.isConnected()).toBe(true)

    // Drained legacy host receives shutdownIfIdle and disconnects; current host stays connected.
    await vi.waitFor(() => {
      expect(legacySrv.shutdownIfIdleCalls()).toBe(1)
      expect(legacyClient?.isConnected()).not.toBe(true)
    })
    expect(currentSrv.shutdownIfIdleCalls()).toBe(0)
    expect(currentClient?.isConnected()).toBe(true)
  })

  it('rechecks and retires a v67 relay host that omits liveRelays from listSessions once shutdownIfIdle stops refusing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-v67-busy-'))
    tempDirs.push(primaryDir)
    const relayDir = relayRuntimeDirFor(primaryDir)
    await mkdir(relayDir, { recursive: true, mode: 0o700 })

    let busy = true
    const legacySrv = await startFakeRelayServer(
      getDaemonSocketPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      getDaemonTokenPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      {
        protocolVersion: PREVIOUS_PROTOCOL_VERSION,
        omitLiveRelaysField: true,
        onShutdownIfIdle: () => !busy
      }
    )
    closers.push(legacySrv.close)

    const adopted = await adoptExistingLazyRelayClients(primaryDir)
    const legacyClient = adopted.find((c) => c.protocolVersion === PREVIOUS_PROTOCOL_VERSION)
    await vi.waitFor(() => expect(legacySrv.shutdownIfIdleCalls()).toBe(1))
    expect(legacyClient?.isConnected()).toBe(true)

    // Once the relay finishes on the server, the scheduled backoff recheck retires and disconnects it.
    busy = false
    await vi.advanceTimersByTimeAsync(LEGACY_RELAY_RECHECK_MS)
    await vi.waitFor(
      () => {
        expect(legacySrv.shutdownIfIdleCalls()).toBe(2)
        expect(legacyClient?.isConnected()).toBe(false)
      },
      { timeout: 5_000 }
    )
  })

  it('reschedules and retires a legacy relay host whose first check fails with a transient error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-transient-err-'))
    tempDirs.push(primaryDir)
    const relayDir = relayRuntimeDirFor(primaryDir)
    await mkdir(relayDir, { recursive: true, mode: 0o700 })

    const legacySrv = await startFakeRelayServer(
      getDaemonSocketPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      getDaemonTokenPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      {
        protocolVersion: PREVIOUS_PROTOCOL_VERSION,
        failListSessionsOnce: true,
        liveRelays: () => 0
      }
    )
    closers.push(legacySrv.close)

    const adopted = await adoptExistingLazyRelayClients(primaryDir)
    const legacyClient = adopted.find((c) => c.protocolVersion === PREVIOUS_PROTOCOL_VERSION)
    await vi.waitFor(() => expect(legacySrv.listSessionsCalls()).toBe(1), { timeout: 5_000 })
    expect(legacySrv.shutdownIfIdleCalls()).toBe(0)
    expect(legacyClient?.isConnected()).toBe(true)

    await vi.advanceTimersByTimeAsync(LEGACY_RELAY_RECHECK_MS)
    await vi.waitFor(
      () => {
        expect(legacySrv.shutdownIfIdleCalls()).toBe(1)
        expect(legacyClient?.isConnected()).toBe(false)
      },
      { timeout: 5_000 }
    )
  })

  it('keeps monitoring a relay host busy by inventory until it drains while primary targets drop recheck', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-busy-inv-'))
    tempDirs.push(primaryDir)
    const relayDir = relayRuntimeDirFor(primaryDir)
    await mkdir(relayDir, { recursive: true, mode: 0o700 })

    let sessions: { id: string; isAlive: boolean }[] = [{ id: 's1', isAlive: true }]
    const legacySrv = await startFakeRelayServer(
      getDaemonSocketPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      getDaemonTokenPath(relayDir, PREVIOUS_PROTOCOL_VERSION),
      {
        protocolVersion: PREVIOUS_PROTOCOL_VERSION,
        sessions: () => sessions,
        liveRelays: () => 0
      }
    )
    closers.push(legacySrv.close)

    const adopted = await adoptExistingLazyRelayClients(primaryDir)
    const legacyClient = adopted.find((c) => c.protocolVersion === PREVIOUS_PROTOCOL_VERSION)
    await vi.waitFor(() => expect(legacySrv.listSessionsCalls()).toBe(1), { timeout: 5_000 })
    expect(legacySrv.shutdownIfIdleCalls()).toBe(0)
    expect(legacyClient?.isConnected()).toBe(true)

    sessions = []
    await vi.advanceTimersByTimeAsync(LEGACY_RELAY_RECHECK_MS)
    await vi.waitFor(
      () => {
        expect(legacySrv.shutdownIfIdleCalls()).toBe(1)
        expect(legacyClient?.isConnected()).toBe(false)
      },
      { timeout: 5_000 }
    )

    // Primary targets (alwaysMonitorRecheck unset) still drop relay recheck once live sessions appear.
    let primaryChecks = 0
    let primaryState: 'relay' | 'session' | 'idle' = 'relay'
    const primaryMonitor = new DrainedLegacyRetirementMonitor<string>({
      isActive: () => true,
      isEligible: () => true,
      listSessionsAndRelays: async () => {
        primaryChecks += 1
        if (primaryState === 'relay') {
          return { sessions: [], liveRelays: 1 }
        }
        return { sessions: primaryState === 'session' ? [{ id: 'p1' }] : [], liveRelays: 0 }
      },
      requestIdleRetirement: async () => ({ state: 'retiring' }),
      onRetired: () => {}
    })
    try {
      await primaryMonitor.check('primary-legacy')
      expect(primaryChecks).toBe(1)
      primaryState = 'session'
      await vi.advanceTimersByTimeAsync(LEGACY_RELAY_RECHECK_MS)
      expect(primaryChecks).toBe(2)
      primaryState = 'idle'
      await vi.advanceTimersByTimeAsync(LEGACY_RELAY_RECHECK_MS * 4)
      expect(primaryChecks).toBe(2)
    } finally {
      primaryMonitor.dispose()
    }
  })

  it('aborts and shuts down a relay launch superseded by shutdownLazyRelayClient({ killDaemon: true })', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-race-'))
    tempDirs.push(primaryDir)
    let markLauncherStarted!: () => void
    const launcherStarted = new Promise<void>((resolve) => {
      markLauncherStarted = resolve
    })
    let releaseLauncher!: () => void
    let shutdownCalled = false

    const inFlight = ensureLazyRelayClient(primaryDir, () => async (socketPath, tokenPath) => {
      markLauncherStarted()
      await new Promise<void>((resolve) => {
        releaseLauncher = resolve
      })
      const srv = await startFakeRelayServer(socketPath, tokenPath)
      closers.push(srv.close)
      return {
        shutdown: async () => {
          shutdownCalled = true
          await srv.close()
        }
      }
    })

    await launcherStarted
    await shutdownLazyRelayClient({ killDaemon: true })
    releaseLauncher()

    await expect(inFlight).resolves.toBeNull()
    expect(shutdownCalled).toBe(true)
  })

  it('joins a launch in progress before complete quit can do its final daemon sweep', async () => {
    const profile = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-quit-'))
    const primaryDir = daemonRuntimeDirFor(profile)
    tempDirs.push(profile)
    const launcherStarted = Promise.withResolvers<void>()
    const allowEndpoint = Promise.withResolvers<void>()
    let leaseReleased = false
    const launch = ensureLazyRelayClient(
      primaryDir,
      () => async (socketPath, tokenPath, _pidPath, _launchNonce, signal) => {
        signal?.addEventListener('abort', () => allowEndpoint.resolve(), { once: true })
        launcherStarted.resolve()
        await allowEndpoint.promise
        const server = new DaemonRelayServer({ socketPath, tokenPath })
        await server.start()
        closers.push(() => server.shutdown())
        return {
          releaseAdoptionLease: () => {
            leaseReleased = true
          },
          shutdown: () => server.shutdown()
        }
      }
    )

    await launcherStarted.promise
    const joined = disconnectAndStopLocalTerminalDaemons(
      profile,
      // ast-grep-ignore: test-no-wall-clock -- The relay binds a real socket during desktop quit.
      Date.now() + 5_000
    ).then(() => leaseReleased)

    await expect(joined).resolves.toBe(true)
    await expect(launch).resolves.toBeNull()
    const endpoint = getDaemonSocketPath(relayRuntimeDirFor(primaryDir))
    expect(endpointIsProvenDead(await probeSocketConnect(endpoint))).toBe(true)
  })

  it('releases the temporary adoption lease once ensureLazyRelayClient connects', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lazy-relay-lease-'))
    tempDirs.push(primaryDir)
    const releaseAdoptionLease = vi.fn()

    const client = await ensureLazyRelayClient(primaryDir, () => async (socketPath, tokenPath) => {
      const srv = await startFakeRelayServer(socketPath, tokenPath)
      closers.push(srv.close)
      return {
        releaseAdoptionLease,
        shutdown: srv.close
      }
    })

    expect(client?.isConnected()).toBe(true)
    expect(releaseAdoptionLease).toHaveBeenCalledTimes(1)
  })

  it('still shuts down a launched relay daemon whose client never connected', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lr-noconn-'))
    tempDirs.push(primaryDir)
    const releaseAdoptionLease = vi.fn()
    const shutdown = vi.fn(async () => {})

    // No server listens at the endpoint, so the connect fails after the launcher returns.
    const client = await ensureLazyRelayClient(primaryDir, () => async () => ({
      releaseAdoptionLease,
      shutdown
    }))
    expect(client).toBeNull()
    expect(releaseAdoptionLease).toHaveBeenCalledTimes(1)

    await shutdownLazyRelayClient({ killDaemon: true })
    expect(shutdown).toHaveBeenCalledTimes(1)
  })

  it('kills an unadopted relay daemon on cold shutdownLazyRelayClient({ killDaemon: true, primaryRuntimeDir })', async () => {
    const primaryDir = await mkdtemp(join(os.tmpdir(), 'orca-lr-cold-'))
    tempDirs.push(primaryDir)
    const relayDir = relayRuntimeDirFor(primaryDir)
    await mkdir(relayDir, { recursive: true, mode: 0o700 })
    const socketPath = getDaemonSocketPath(relayDir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(relayDir, PROTOCOL_VERSION)
    let shutdownReceived = false
    const srv = await startFakeRelayServer(socketPath, tokenPath, {
      onShutdown: () => {
        shutdownReceived = true
      }
    })
    closers.push(srv.close)

    await shutdownLazyRelayClient({ killDaemon: true, primaryRuntimeDir: primaryDir })
    expect(shutdownReceived).toBe(true)
  })
})
