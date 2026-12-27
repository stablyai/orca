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
import { DaemonConnectionLostError } from '../protocol/daemon-errors'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { createOutOfProcessLauncher } from './daemon-out-of-process-launcher'
import { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from './daemon-spawner'
import { createSameProtocolHandoverAttempt } from './daemon-live-handover'
import {
  recoverAmbiguousSameProtocolHandover,
  retireLegacyHandoverSource
} from './daemon-live-handover-rebind'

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

  it('waits for retiring handover daemon PIDs to exit before returning retired or recovered', async () => {
    const children: ReturnType<typeof spawn>[] = []
    const spawnChild = (code: string) => {
      const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore', windowsHide: true })
      children.push(child)
      expect(child.pid).toBeGreaterThan(0)
      return child.pid!
    }
    const startedAtMs = 1_700_000_000_000
    try {
      const legacyPid = spawnChild('setTimeout(() => process.exit(0), 150)')
      let legacyDisconnected = false
      const legacyClient = {
        getDaemonIdentity: () => ({
          pid: legacyPid,
          startedAtMs,
          launchNonce: 'retiring-legacy-nonce'
        }),
        request: vi.fn().mockResolvedValue({ retiring: true }),
        disconnect: vi.fn(() => void (legacyDisconnected = true)),
        isConnected: () => !legacyDisconnected
      }
      const retired = await retireLegacyHandoverSource(
        legacyClient,
        { protocolVersion: 73, pidPath: '/tmp/p', tokenPath: '/tmp/t', socketPath: '/tmp/s' },
        'retiring-legacy-nonce'
      )
      expect(retired).toBe('retired')
      expect(legacyDisconnected).toBe(true)
      expect(inspectProcessLiveness(legacyPid).status).toBe('exited')

      const retainedPid = spawnChild('setInterval(() => {}, 1000)')
      const retainedClient = {
        getDaemonIdentity: () => ({
          pid: retainedPid,
          startedAtMs,
          launchNonce: 'retained-legacy-nonce'
        }),
        request: vi.fn().mockResolvedValue({ retiring: false, retainedForChats: true }),
        disconnect: vi.fn(),
        isConnected: () => true
      }
      const retained = await retireLegacyHandoverSource(
        retainedClient,
        { protocolVersion: 73, pidPath: '/tmp/p', tokenPath: '/tmp/t', socketPath: '/tmp/s' },
        'retained-legacy-nonce'
      )
      expect(retained).toBe('retained')
      expect(retainedClient.disconnect).not.toHaveBeenCalled()
      expect(inspectProcessLiveness(retainedPid).status).toBe('live')

      const recoveredPid = spawnChild('setTimeout(() => process.exit(0), 150)')
      const incumbent = {
        getDaemonIdentity: () => ({
          pid: recoveredPid,
          startedAtMs,
          launchNonce: 'retiring-incumbent-nonce'
        }),
        request: vi.fn().mockResolvedValue({ retiring: true }),
        disconnect: vi.fn()
      }
      const stagedClient = {
        request: vi.fn().mockImplementation(async (type: string) => {
          if (type === 'canImportHandover') {
            return { ok: true }
          }
          if (type === 'listSessions') {
            return { sessions: [{ id: 's-1' }] }
          }
          return { ok: true }
        }),
        disconnect: vi.fn()
      }
      const recovered = await recoverAmbiguousSameProtocolHandover({
        incumbent,
        stagedClient,
        target: { socketPath: '/tmp/s', tokenPath: '/tmp/t', pidPath: '/tmp/p' },
        cleanupStaging: async () => {},
        onIncumbentRetiring: () => {}
      })
      expect(recovered).toBe(true)
      expect(inspectProcessLiveness(recoveredPid).status).toBe('exited')
    } finally {
      for (const child of children) {
        try {
          child.kill('SIGKILL')
        } catch {}
      }
    }
  })
})
