import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { DaemonServer } from '../server/daemon-server'
import { DaemonClient } from '../transport/client/daemon-client'
import * as rustDaemonTelemetry from '../../telemetry/rust-native-daemon-telemetry'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import { getProcessStartedAtMs } from '../endpoint/identity/daemon-process-start-time'
import * as daemonEndpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonConnectionLostError, DaemonRequestTimeoutError } from '../protocol/daemon-errors'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import {
  DaemonEndpointOwnershipError,
  holdDaemonAdoptionLease,
  releaseDaemonAdoptionLease
} from './daemon-endpoint-adoption'
import * as health from '../health/daemon-health'
import { createOutOfProcessLauncher } from './daemon-out-of-process-launcher'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from './daemon-spawner'
import { createSameProtocolHandoverAttempt } from './daemon-live-handover'
import * as daemonEndpointExitWait from './daemon-endpoint-exit-wait'
import {
  waitForDaemonEndpointAndProcessDead,
  waitForDaemonEndpointAndProcessDeadStatus
} from './daemon-endpoint-exit-wait'
import { replaceStaleOrMismatchedDaemon } from './daemon-stale-replacement'

describe('Idle stale-daemon cleanup and exited-incumbent handover safety', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('never signals an unapproved, unresponsive generation during discovery or relaunch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-restart-owner-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = getDaemonTokenPath(dir)
    const pidPath = getDaemonPidPath(dir)
    const child = spawn(
      process.execPath,
      ['-e', 'process.stdin.resume()', 'daemon-entry', socketPath, tokenPath],
      { windowsHide: true }
    )
    try {
      const owner = { pid: child.pid!, startedAtMs: null, launchNonce: 'successor' }
      const approved = {
        pid: process.pid,
        startedAtMs: 1_700_000_000_000,
        launchNonce: 'predecessor'
      }
      publishDaemonPidFile(pidPath, owner)
      const launch = createOutOfProcessLauncher(dir)
      for (const approval of [null, approved]) {
        await expect(
          launch({ socketPath, tokenPath, pidPath, restartOwner: approval })
        ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
        expect(inspectProcessLiveness(owner.pid).status).toBe('live')
      }
    } finally {
      child.kill()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'recovers a hung hello only for the matching app launch, PID record and OS process',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-hung-'))
      tempDirs.push(dir)
      const socket = getDaemonSocketPath(dir)
      const token = getDaemonTokenPath(dir)
      // Only the first control hello answers, with a replacement identity despite the owned record.
      const script = `
        let answered = false
        require('node:net').createServer(s => s.once('data', () => {
          if (answered) return
          answered = true
          const daemonIdentity = { pid: process.pid, startedAtMs: 1, launchNonce: 'replacement' }
          s.write(JSON.stringify({ ok: true, daemonIdentity }) + '\\n')
        })).listen(process.argv[2], () => console.log('ready'))
      `
      const child = spawn(
        process.execPath,
        ['-e', script, 'daemon-entry', socket, token, '--launch-nonce', 'owned'],
        { windowsHide: true }
      )
      const connect = vi
        .spyOn(DaemonClient.prototype, 'ensureConnected')
        .mockImplementation(function (this: DaemonClient) {
          return this.ensureConnectedWithin(100)
        })
      try {
        await once(child.stdout, 'data')
        const pid = child.pid!
        const owner = { pid, startedAtMs: getProcessStartedAtMs(pid)!, launchNonce: 'owned' }
        const cleanup = (expected: typeof owner, ownedLaunchNonce?: string) =>
          cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, expected, { ownedLaunchNonce })
        await writeFile(getDaemonPidPath(dir), JSON.stringify(owner))
        await expect(cleanup(owner, 'owned')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
        expect(inspectProcessLiveness(pid).status).toBe('live')
        for (const wrong of [
          { ...owner, launchNonce: 'other' },
          { ...owner, startedAtMs: owner.startedAtMs - 60_000 }
        ]) {
          await writeFile(getDaemonPidPath(dir), JSON.stringify(wrong))
          await expect(cleanup(wrong, wrong.launchNonce)).rejects.toBeInstanceOf(
            DaemonEndpointOwnershipError
          )
        }
        await writeFile(getDaemonPidPath(dir), JSON.stringify(owner))
        await expect(cleanup(owner)).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
        expect(inspectProcessLiveness(pid).status).toBe('live')
        await expect(cleanup(owner, 'owned')).resolves.toMatchObject({ cleaned: true })
        expect(inspectProcessLiveness(pid).status).toBe('exited')
      } finally {
        connect.mockRestore()
        child.kill()
      }
    }
  )

  it('preserves an apparently idle daemon when another client still holds it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-idle-client-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = getDaemonTokenPath(dir)
    const pidPath = getDaemonPidPath(dir)
    const owner = { pid: process.pid, startedAtMs: 1_700_000_000_000, launchNonce: 'held' }
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      ...owner,
      publishEndpointOwnership: () => publishDaemonPidFile(pidPath, owner),
      spawnSubprocess: (opts) => createPtySubprocess(opts),
      ptySpawnHealthCheck: async () => {}
    })
    const observer = new DaemonClient({ socketPath, tokenPath })
    const resolver = vi
      .spyOn(health, 'getMacDaemonSystemResolverHealth')
      .mockResolvedValue('unhealthy')
    try {
      await server.start()
      await observer.ensureConnected()
      const handle = await createOutOfProcessLauncher(dir)({ socketPath, tokenPath, pidPath })
      handle.releaseAdoptionLease?.()
      expect(handle.adopted).toBe(true)
      await expect(observer.request('listSessions', undefined)).resolves.toMatchObject({
        sessions: []
      })
    } finally {
      resolver.mockRestore()
      observer.disconnect()
      await server.shutdown()
    }
  })

  it('retires an idle daemon via the connected adoption client, retries past trailing probes, and guards live PIDs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-idle-cleanup-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    const exitedChild = spawnSync(process.execPath, ['-e', ''])
    const exitedPid = exitedChild.pid!
    const incumbent = (pid: number) => ({
      incumbentIdentity: {
        pid,
        startedAtMs: 1_700_000_000_000,
        launchNonce: 'original'
      }
    })
    expect(exitedPid).toBeGreaterThan(0)
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-idle-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: process.pid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-idle-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts)
    })
    await server.start()
    const adoptionClient = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    try {
      // Hold adoptionClient open so probing with mismatched expectedOwnerPid does not trigger idle self-retirement.
      await adoptionClient.ensureConnectedWithin(3_000)

      // Mismatched expectedOwnerPid must return cleaned:false without retiring the running daemon.
      const wrongOwner = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, exitedPid, {
        idleOnly: true
      })
      expect(wrongOwner).toEqual({ cleaned: false, killedCount: 0 })
      expect(adoptionClient.isConnected()).toBe(true)

      // Handover against a concurrent replacement whose PID differs from incumbentPid must decline without launching staged.
      let unexpectedStagedLaunches = 0
      const wrongIncumbentAttempt = createSameProtocolHandoverAttempt({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        pidPath,
        protocolVersion: PROTOCOL_VERSION,
        leaseHandle: async (h) => h,
        launchStaged: async () => {
          unexpectedStagedLaunches += 1
          return null
        }
      })
      expect(await wrongIncumbentAttempt(incumbent(exitedPid))).toEqual({
        status: 'declined'
      })
      expect(unexpectedStagedLaunches).toBe(0)

      // Deterministically simulate a first-call { retiring: false } (e.g. draining probe FIN) followed by real retirement on retry.
      const realRequest = adoptionClient.request.bind(adoptionClient)
      let shutdownCalls = 0
      const fakeRetryRequest: typeof adoptionClient.request = async <T>(
        type: Parameters<typeof adoptionClient.request>[0],
        payload: Parameters<typeof adoptionClient.request>[1],
        timeoutMs?: number
      ): Promise<T> => {
        if (type === 'shutdownIfIdle' && shutdownCalls === 0) {
          shutdownCalls += 1
          return JSON.parse('{"retiring":false}')
        }
        return await realRequest<T>(type, payload, timeoutMs)
      }
      vi.spyOn(adoptionClient, 'request').mockImplementation(fakeRetryRequest)
      // Simulate an out-of-process daemon draining after unlinking pidPath: cleanup must wait until observedPid exits.
      const retiringOutOfProcess = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 250)'])
      try {
        const first = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
          idleOnly: true,
          existingClient: adoptionClient,
          observedPid: retiringOutOfProcess.pid!
        })
        expect(first).toEqual({
          cleaned: true,
          killedCount: 0,
          killedRelayCount: 0,
          idleOutcome: 'retired'
        })
        expect(inspectProcessLiveness(retiringOutOfProcess.pid!).status).toBe('exited')
        expect(shutdownCalls).toBe(1)
        expect(adoptionClient.isConnected()).toBe(false)
      } finally {
        retiringOutOfProcess.kill()
      }

      // After orderly shutdownIfIdle, pidPath must be gone so a fresh replacement's publishDaemonPidFile (flag: 'wx') succeeds without EEXIST.
      publishDaemonPidFile(pidPath, {
        pid: process.pid,
        startedAtMs: 1_700_000_000_000,
        launchNonce: 'nonce-replacement-1'
      })

      // Concurrent replacement negative check: even when observedPid exited, a live PID in pidPath must NEVER report cleaned:true or incumbent-exited.
      expect(
        await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
          idleOnly: true,
          observedPid: process.pid
        })
      ).toEqual({ cleaned: false, killedCount: 0 })
      expect(
        await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
          idleOnly: true,
          observedPid: exitedPid
        })
      ).toEqual({ cleaned: false, killedCount: 0, idleOutcome: 'replaced' })

      const attempt = createSameProtocolHandoverAttempt({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        pidPath,
        protocolVersion: PROTOCOL_VERSION,
        leaseHandle: async (h) => h,
        launchStaged: async () => null
      })
      const trackSpy = vi.spyOn(rustDaemonTelemetry, 'trackRustNativeDaemonLaunch')
      try {
        expect(await attempt(incumbent(exitedPid))).toEqual({ status: 'declined' })
        expect(await attempt(incumbent(process.pid))).toEqual({ status: 'declined' })
        if (process.platform !== 'linux') {
          expect(trackSpy).toHaveBeenCalledWith(
            expect.objectContaining({
              daemon: 'terminal_host',
              outcome: 'fallback_node',
              reason: 'handover_failed',
              detail: 'connect_failed'
            })
          )
        }

        // Leftover pidPath from an abruptly exited incumbent must be fenced-unlinked so publishDaemonPidFile (flag: 'wx') succeeds.
        await rm(pidPath, { force: true })
        await writeFile(
          pidPath,
          JSON.stringify({ pid: exitedPid, launchNonce: 'nonce-abrupt-exit' })
        )
        trackSpy.mockClear()

        expect(
          await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
            idleOnly: true,
            observedPid: exitedPid
          })
        ).toEqual({ cleaned: true, killedCount: 0 })
        publishDaemonPidFile(pidPath, {
          pid: exitedPid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-after-reclaim'
        })

        // DaemonConnectionLostError during shutdownIfIdle (extends DaemonProtocolError) verifies exit and reclaims leftover pidPath.
        const fakeDropClient = new DaemonClient({
          socketPath,
          tokenPath,
          protocolVersion: PROTOCOL_VERSION
        })
        vi.spyOn(fakeDropClient, 'isConnected').mockReturnValue(true)
        vi.spyOn(fakeDropClient, 'request').mockRejectedValue(
          new DaemonConnectionLostError('Daemon connection lost during shutdownIfIdle')
        )
        expect(
          await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
            idleOnly: true,
            existingClient: fakeDropClient,
            observedPid: exitedPid
          })
        ).toEqual({ cleaned: true, killedCount: 0, idleOutcome: 'retired' })

        // Draining incumbent without reusableClient (e.g. daemon-relay-entry.js) waits out exit before returning cleaned:true.
        const drainingRelay = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 150)'])
        try {
          expect(
            await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
              idleOnly: true,
              observedPid: drainingRelay.pid!
            })
          ).toEqual({ cleaned: true, killedCount: 0 })
        } finally {
          drainingRelay.kill()
        }

        // Exited incumbent reports incumbent-exited without handover_failed telemetry (including on Linux without pty-host-v1.pid).
        expect(await attempt(incumbent(exitedPid))).toEqual({ status: 'incumbent-exited' })
        expect(trackSpy).not.toHaveBeenCalled()

        // Incumbent still draining disposeResources (~150ms) before exiting must be waited out and reported as incumbent-exited.
        const drainingChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 150)'])
        try {
          expect(await attempt(incumbent(drainingChild.pid!))).toEqual({
            status: 'incumbent-exited'
          })
          expect(trackSpy).not.toHaveBeenCalled()
        } finally {
          drainingChild.kill()
        }
      } finally {
        trackSpy.mockRestore()
      }
    } finally {
      adoptionClient.disconnect()
      await server.shutdown().catch(() => {})
    }
  })

  it('keeps one authenticated client across busy idle cleanup, handover decline, and preservation without triggering idle shutdown', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-busy-lease-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    let idleShutdownFired = false
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-busy-lease-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: process.pid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-busy-lease-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts),
      onIdleShutdown: () => {
        idleShutdownFired = true
      }
    })
    await server.start()
    const adoptionClient = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    try {
      await adoptionClient.ensureConnectedWithin(3_000)
      const realRequest = adoptionClient.request.bind(adoptionClient)
      const busyRequest: typeof adoptionClient.request = async <T>(
        type: Parameters<typeof adoptionClient.request>[0],
        payload: Parameters<typeof adoptionClient.request>[1],
        timeoutMs?: number
      ): Promise<T> => {
        if (type === 'shutdownIfIdle') {
          return JSON.parse('{"retiring":false}')
        }
        return await realRequest<T>(type, payload, timeoutMs)
      }
      vi.spyOn(adoptionClient, 'request').mockImplementation(busyRequest)

      let handoverReceivedClient: DaemonClient | undefined
      let preservedClient: DaemonClient | undefined
      const attempt = createSameProtocolHandoverAttempt({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        pidPath,
        protocolVersion: PROTOCOL_VERSION,
        leaseHandle: async (h) => h,
        launchStaged: async () => null
      })
      const handle = await replaceStaleOrMismatchedDaemon(
        {
          runtimeDir: dir,
          stalePackagedBundle: true,
          pidRecordPid: process.pid,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => adoptionClient,
          tryLiveHandover: async (opts) => {
            handoverReceivedClient = opts?.incumbentClient
            return await attempt(opts)
          },
          preserveDaemon: async (_mode, connectedClient) => {
            preservedClient = connectedClient
            return await holdDaemonAdoptionLease(
              { shutdown: async () => {} },
              { socketPath, tokenPath, pidPath, connectedClient }
            )
          }
        },
        { cleanupIdleDaemon: cleanupDaemonForProtocol }
      )

      expect(handle).not.toBeNull()
      expect(handoverReceivedClient).toBe(adoptionClient)
      expect(preservedClient).toBe(adoptionClient)
      expect(adoptionClient.isConnected()).toBe(true)
      expect(idleShutdownFired).toBe(false)
      releaseDaemonAdoptionLease(handle)
    } finally {
      adoptionClient.disconnect()
      await server.shutdown().catch(() => {})
    }
  })

  it('aborts with DaemonEndpointOwnershipError instead of handing over or preserving when an acknowledged retiring daemon exceeds exit wait', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-retiring-timeout-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-retiring-timeout-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: process.pid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-retiring-timeout-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts)
    })
    await server.start()
    const adoptionClient = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    // Simulate a slow-exiting incumbent process that outlives the idle-retire wait.
    const slowChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'])
    try {
      await adoptionClient.ensureConnectedWithin(3_000)
      let handoverCalled = false
      let preserveCalled = false
      await expect(
        replaceStaleOrMismatchedDaemon(
          {
            runtimeDir: dir,
            stalePackagedBundle: true,
            pidRecordPid: slowChild.pid!,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => adoptionClient,
            tryLiveHandover: async () => {
              handoverCalled = true
              return { status: 'declined' }
            },
            preserveDaemon: async () => {
              preserveCalled = true
              return { shutdown: async () => {} }
            }
          },
          {
            cleanupIdleDaemon: (r, p, _owner, opts) =>
              cleanupDaemonForProtocol(r, p, undefined, {
                ...opts,
                observedPid: slowChild.pid!,
                idleRetireWaitMs: 150
              })
          }
        )
      ).rejects.toThrow(DaemonEndpointOwnershipError)
      expect(handoverCalled).toBe(false)
      expect(preserveCalled).toBe(false)
      expect(adoptionClient.isConnected()).toBe(false)
    } finally {
      slowChild.kill()
      adoptionClient.disconnect()
      await server.shutdown().catch(() => {})
    }
  })

  it('waits past transient listener drain when listenerDrainMs is set, but adopts normally if a replacement owns pidPath', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-listener-drain-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    const retiringChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 250)'])
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-drain-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: retiringChild.pid!,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-drain-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts)
    })
    await server.start()
    try {
      // Close the server after 180ms (> 2 * 50ms probe polls) while retiringChild exits at 250ms.
      setTimeout(() => void server.shutdown(), 180)
      const drained = await waitForDaemonEndpointAndProcessDead(
        socketPath,
        pidPath,
        retiringChild.pid!,
        2_000,
        { listenerDrainMs: 1_500 }
      )
      expect(drained).toBe(true)

      // If another live owner already wrote pidPath, status must be 'replaced' so stale replacement adopts normally.
      const replacementServer = new DaemonServer({
        socketPath,
        tokenPath,
        pidPath,
        launchNonce: 'nonce-drain-2',
        publishEndpointOwnership: (targetPidPath) =>
          publishDaemonPidFile(targetPidPath ?? pidPath, {
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            launchNonce: 'nonce-drain-2'
          }),
        protocolVersion: PROTOCOL_VERSION,
        spawnSubprocess: (opts) => createPtySubprocess(opts)
      })
      await replacementServer.start()
      try {
        const status = await waitForDaemonEndpointAndProcessDeadStatus(
          socketPath,
          pidPath,
          retiringChild.pid!,
          2_000,
          { listenerDrainMs: 1_500 }
        )
        expect(status).toBe('replaced')

        let handoverCalled = false
        let preservedMode: string | undefined = 'unset'
        const handle = await replaceStaleOrMismatchedDaemon(
          {
            runtimeDir: dir,
            stalePackagedBundle: true,
            pidRecordPid: retiringChild.pid!,
            releaseAdoptionClient: () => {},
            tryLiveHandover: async () => {
              handoverCalled = true
              return { status: 'declined' }
            },
            preserveDaemon: async (mode) => {
              preservedMode = mode
              return await holdDaemonAdoptionLease(
                { shutdown: async () => {} },
                { socketPath, tokenPath, pidPath }
              )
            }
          },
          {
            cleanupIdleDaemon: async () => ({
              cleaned: false,
              killedCount: 0,
              idleOutcome: 'replaced'
            })
          }
        )
        expect(handle).not.toBeNull()
        expect(handoverCalled).toBe(false)
        expect(preservedMode).toBeUndefined()
        releaseDaemonAdoptionLease(handle)
      } finally {
        await replacementServer.shutdown().catch(() => {})
      }
    } finally {
      retiringChild.kill()
      await server.shutdown().catch(() => {})
    }
  })

  it('reports staged_launch_failed without false incumbent-exited when non-borrowed handover throws before retirement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-nonborrowed-throw-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-nonborrowed-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: process.pid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-nonborrowed-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts)
    })
    await server.start()
    const trackSpy = vi.spyOn(rustDaemonTelemetry, 'trackRustNativeDaemonLaunch')
    const confirmExitSpy = vi.spyOn(daemonEndpointExitWait, 'confirmHandoverIncumbentExited')
    try {
      // Without borrowed incumbentClient, abortStaged() disconnects incumbent, triggering idle shutdown on an idle server.
      // Because incumbent was STILL connected when launchStaged threw, handover must report declined + staged_launch_failed, NOT incumbent-exited.
      const attempt = createSameProtocolHandoverAttempt({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        pidPath,
        protocolVersion: PROTOCOL_VERSION,
        leaseHandle: async (h) => h,
        launchStaged: async () => {
          throw new Error('simulated staged launch boom')
        }
      })
      const result = await attempt({ incumbentPid: process.pid })
      expect(result).toEqual({ status: 'declined' })
      if (process.platform !== 'linux') {
        expect(confirmExitSpy).not.toHaveBeenCalled()
        expect(trackSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            daemon: 'terminal_host',
            outcome: 'fallback_node',
            reason: 'handover_failed',
            detail: 'staged_launch_failed'
          })
        )
      }
    } finally {
      confirmExitSpy.mockRestore()
      trackSpy.mockRestore()
      await server.shutdown().catch(() => {})
    }
  })

  it('bails out promptly instead of spinning for idleRetireWaitMs when idleTransportFailed hits a live busy daemon', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-transport-live-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-transport-live-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: process.pid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-transport-live-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts)
    })
    await server.start()
    const fakeDropClient = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    vi.spyOn(fakeDropClient, 'isConnected').mockReturnValue(true)
    vi.spyOn(fakeDropClient, 'request').mockRejectedValue(
      new DaemonConnectionLostError('transient reset')
    )
    const probeSpy = vi.spyOn(daemonEndpointProbe, 'probeSocketConnect')
    try {
      const res = await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, undefined, {
        idleOnly: true,
        existingClient: fakeDropClient,
        observedPid: process.pid,
        idleRetireWaitMs: 5_000
      })
      expect(res).toEqual({ cleaned: false, killedCount: 0 })
      expect(probeSpy.mock.calls.length).toBeLessThanOrEqual(3)
    } finally {
      probeSpy.mockRestore()
      fakeDropClient.disconnect()
      await server.shutdown().catch(() => {})
    }
  })

  it('aborts export state or disconnects borrowed incumbent when exportHandoverState times out client-side', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-export-timeout-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(dir, PROTOCOL_VERSION)
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: 'nonce-export-timeout-1',
      publishEndpointOwnership: (targetPidPath) =>
        publishDaemonPidFile(targetPidPath ?? pidPath, {
          pid: process.pid,
          startedAtMs: 1_700_000_000_000,
          launchNonce: 'nonce-export-timeout-1'
        }),
      protocolVersion: PROTOCOL_VERSION,
      spawnSubprocess: (opts) => createPtySubprocess(opts)
    })
    await server.start()
    const client = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    const trackSpy = vi.spyOn(rustDaemonTelemetry, 'trackRustNativeDaemonLaunch')
    try {
      if (process.platform === 'linux') {
        return
      }
      await client.ensureConnectedWithin(3_000)
      const realRequest = client.request.bind(client)
      const abortCalls: string[] = []
      let failAbort = false
      const requestMock: typeof client.request = async <T>(
        type: Parameters<typeof client.request>[0],
        payload: Parameters<typeof client.request>[1],
        timeoutMs?: number
      ): Promise<T> => {
        if (type === 'exportHandoverState') {
          throw new DaemonRequestTimeoutError('exportHandoverState timed out')
        }
        if (type === 'abortHandoverState') {
          abortCalls.push(type)
          if (failAbort) {
            throw new DaemonRequestTimeoutError('abortHandoverState timed out')
          }
          return await realRequest<T>(type, payload, timeoutMs)
        }
        return await realRequest<T>(type, payload, timeoutMs)
      }
      vi.spyOn(client, 'request').mockImplementation(requestMock)

      const makeAttempt = () =>
        createSameProtocolHandoverAttempt({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          pidPath,
          protocolVersion: PROTOCOL_VERSION,
          leaseHandle: async (h) => h,
          launchStaged: async (stagingSocket, stagingToken) => {
            const s = new DaemonServer({
              socketPath: stagingSocket,
              tokenPath: stagingToken,
              protocolVersion: PROTOCOL_VERSION,
              spawnSubprocess: (opts) => createPtySubprocess(opts)
            })
            await s.start()
            return { shutdown: () => s.shutdown() }
          }
        })

      // Case 1: exportHandoverState times out client-side (bundlePath === null), abortHandoverState succeeds -> keeps borrowed client.
      expect(await makeAttempt()({ incumbentPid: process.pid, incumbentClient: client })).toEqual({
        status: 'declined'
      })
      expect(abortCalls).toEqual(['abortHandoverState'])
      expect(client.isConnected()).toBe(true)

      // Case 2: exportHandoverState times out AND abortHandoverState fails -> must disconnect borrowed client so server's disconnect backstop aborts export.
      failAbort = true
      expect(await makeAttempt()({ incumbentPid: process.pid, incumbentClient: client })).toEqual({
        status: 'declined'
      })
      expect(abortCalls).toEqual(['abortHandoverState', 'abortHandoverState'])
      expect(client.isConnected()).toBe(false)
    } finally {
      trackSpy.mockRestore()
      client.disconnect()
      await server.shutdown().catch(() => {})
    }
  })
})
