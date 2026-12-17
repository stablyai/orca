import { EventEmitter } from 'node:events'
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import * as endpointProbe from '../../endpoint/publication/daemon-endpoint-probe'
import {
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
import { probePreConnectCleanupResult } from '../../launch/daemon-cleanup-probes'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import { killStaleDaemon } from '../../launch/daemon-stale-kill'
import * as daemonLifecycleEvent from '../../observability/daemon-lifecycle-event'
import {
  createCurrentDaemonAdapter,
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationLeasedAtInit,
  noteDaemonIncarnationObservedLive,
  noteDaemonIncarnationProvenStopped,
  noteDaemonIncarnationStoppedByRestart,
  noteDaemonShutdownDispatched
} from './daemon-current-adapter'

function cleanupRelocatedSocketDir(dir: string): void {
  const uid = process.getuid?.()
  if (process.platform === 'win32' || uid === undefined) {
    return
  }
  const socketPath = getDaemonSocketPath(dir)
  const relocatedDir = dirname(socketPath)
  if (
    socketPath.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`) &&
    relocatedDir === shortDaemonSocketDir(dir, uid)
  ) {
    rmSync(socketPath, { force: true })
    try {
      rmdirSync(relocatedDir)
    } catch {
      // Ignore ENOENT/ENOTEMPTY when another socket or no relocated dir exists.
    }
  }
}

it('preserves live guards across acked-unexited timeouts, draining idle retirement, unknown probes, PID reuse, reversed wall clocks, and ESRCH unknown-probe teardown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-guard-order-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  const pidPath = getDaemonPidPath(dir)
  try {
    // Round 38 H1: Acknowledged shutdown whose process stays signal-live after unlinking artifacts suppresses
    // died_respawn telemetry WITHOUT clearing the live launch guard across consecutive automatic retries.
    const liveAckA = { pid: 9_301, startedAtMs: 1_000, launchNonce: 'r38-h1-ack-A' }
    await rm(pidPath, { force: true })
    const killH1 = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const warnH1 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackH1 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const h1Guards: unknown[] = []
    let h1Spawns = 0
    const spawnerH1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        h1Guards.push(knownOwner)
        await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: null,
          knownOwner,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'r38-h1-next',
          onIncumbentReplaced
        })
        h1Spawns++
        return { launchNonce: 'r38-h1-unexpected', shutdown: async () => {} }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerH1, liveAckA)
      noteDaemonShutdownDispatched(spawnerH1, liveAckA, { acknowledged: true })
      noteDaemonIncarnationStoppedByRestart(spawnerH1, liveAckA)
      const respawnH1 = createCurrentDaemonRespawnHandler(spawnerH1, () => liveAckA)
      await expect(respawnH1('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await expect(respawnH1('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(h1Guards).toEqual([liveAckA, liveAckA])
      expect(h1Spawns).toBe(0)
      expect(trackH1).not.toHaveBeenCalled()
    } finally {
      killH1.mockRestore()
      warnH1.mockRestore()
      trackH1.mockRestore()
    }

    // Round 38 H2:
    // (a) Initial 'missing' probe followed by persistent 'unknown' probes in non-idle waitForProcessExit throws
    //     DaemonEndpointOwnershipError (never returning cleaned: false).
    // (b) Owned killStaleDaemon after confirmed SIGTERM exit STILL returns liveOwnerSurvived: true on final 'unknown' probe.
    const liveH2A = { pid: 9_310, startedAtMs: 1_000, launchNonce: 'r38-h2-A' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, liveH2A)
    const killH2Live = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let h2ProbeCalls = 0
    const probeH2 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockImplementation(async () => {
      h2ProbeCalls++
      return h2ProbeCalls === 1 ? 'missing' : 'unknown'
    })
    let h2Stopped = 0
    vi.useFakeTimers()
    try {
      const h2Promise = probePreConnectCleanupResult({
        socketPath,
        pidPath,
        idleOnly: false,
        idleErrorExitWaitMs: 50,
        expectedOwner: liveH2A,
        expectedOwnerPid: liveH2A.pid,
        observedPid: liveH2A.pid,
        preProbeLegacyPid: null,
        options: {
          waitForProcessExit: true,
          onTargetStopped: () => {
            h2Stopped++
          }
        }
      })
      const h2Rejection = expect(h2Promise).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await vi.advanceTimersByTimeAsync(6_000)
      await h2Rejection
      expect(h2Stopped).toBe(0)
    } finally {
      vi.useRealTimers()
      killH2Live.mockRestore()
      probeH2.mockRestore()
    }

    const inspectMatch = vi
      .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
      .mockResolvedValue('match')
    const killH2Sig = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGTERM') {
        return true
      }
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    try {
      expect(
        await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
          expectedOwner: liveH2A,
          requiredLaunchNonce: liveH2A.launchNonce,
          probeEndpoint: async () => 'unknown'
        })
      ).toEqual({ killed: true, liveOwnerSurvived: true })
    } finally {
      inspectMatch.mockRestore()
      killH2Sig.mockRestore()
    }

    // Round 38 M1(a): Consuming watched exit 139 on ownership refusal retains exact exit proof so subsequent
    // missing-endpoint retries launch cleanly even if an unrelated process reuses A's PID.
    const crashedM1A = { pid: 9_320, startedAtMs: 1_000, launchNonce: 'r38-m1-A' }
    const childM1A = new EventEmitter()
    watchLaunchedDaemonExit(childM1A, crashedM1A)
    await rm(pidPath, { force: true })
    const killM1Reuse = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const warnM1 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackM1 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const m1Guards: unknown[] = []
    let m1Step = 0
    const spawnerM1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        m1Step++
        m1Guards.push(knownOwner)
        if (m1Step === 1) {
          throw new DaemonEndpointOwnershipError('transient refusal after 139')
        }
        const preserved = await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: null,
          knownOwner,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'r38-m1-B',
          onIncumbentReplaced
        })
        if (preserved) {
          return preserved
        }
        return {
          launchNonce: 'r38-m1-B',
          observedIdentity: { pid: 9_321, startedAtMs: 2_000, launchNonce: 'r38-m1-B' },
          shutdown: async () => {}
        }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerM1, crashedM1A)
      childM1A.emit('exit', 139, null)
      const respawnM1 = createCurrentDaemonRespawnHandler(spawnerM1, () => crashedM1A)
      await expect(respawnM1('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(trackM1.mock.calls).toEqual([['died_respawn']])
      expect(takeLastDaemonExit(undefined, crashedM1A)).toBeNull()
      await respawnM1('daemon_died')
      expect(m1Guards).toEqual([crashedM1A, null])
    } finally {
      killM1Reuse.mockRestore()
      warnM1.mockRestore()
      trackM1.mockRestore()
      clearDaemonExitRecords()
    }

    // Round 38 M1(b): confirmedAbsentOnly from preflight records provenStopped in daemon-current-adapter
    // without suppressing died_respawn telemetry, so a subsequent retry sees knownOwner=null even if PID is reused.
    const m1bOwner = { pid: 9_325, startedAtMs: 1_000, launchNonce: 'r38-m1b-A' }
    const m1bGuards: unknown[] = []
    let m1bStep = 0
    const warnM1b = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackM1b = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const spawnerM1b = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        m1bStep++
        m1bGuards.push(knownOwner)
        if (m1bStep === 1) {
          onIncumbentReplaced?.(m1bOwner, { confirmedAbsentOnly: true })
          throw new DaemonEndpointOwnershipError('B claimed endpoint after A vanished')
        }
        return {
          launchNonce: 'r38-m1b-B',
          observedIdentity: { pid: 9_326, startedAtMs: 2_000, launchNonce: 'r38-m1b-B' },
          shutdown: async () => {}
        }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerM1b, m1bOwner)
      const respawnM1b = createCurrentDaemonRespawnHandler(spawnerM1b, () => m1bOwner)
      await expect(respawnM1b('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await respawnM1b('daemon_died')
      expect(m1bGuards).toEqual([m1bOwner, null])
      expect(trackM1b.mock.calls).toEqual([['died_respawn']])
    } finally {
      warnM1b.mockRestore()
      trackM1b.mockRestore()
    }

    // Round 38 M2: Equal (+0ms) and reversed (-500ms) wall-clock start times still rank newly installed A
    // ahead of stale auth X (both with watched exit 139 and unwatched adopted X), yielding guards [X, A],
    // preserving torn pidPath, and emitting no false death for live A.
    for (const [offsetMs, watchedX] of [
      [0, true],
      [-500, true],
      [-500, false]
    ] as const) {
      const oldM2X = {
        pid: 9_330,
        startedAtMs: 2_000,
        launchNonce: `r38-m2-X-${offsetMs}-${watchedX}`
      }
      const freshM2A = {
        pid: 9_331,
        startedAtMs: 2_000 + offsetMs,
        launchNonce: `r38-m2-A-${offsetMs}-${watchedX}`
      }
      const childM2X = new EventEmitter()
      if (watchedX) {
        watchLaunchedDaemonExit(childM2X, oldM2X)
      }
      await rm(pidPath, { force: true })
      const killM2 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
        if (pid === oldM2X.pid) {
          throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
        }
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      })
      const warnM2 = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const trackM2 = vi
        .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
        .mockImplementation(() => {})
      const m2Guards: unknown[] = []
      let m2Spawns = 0
      const spawnerM2 = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
          m2Guards.push(knownOwner)
          if (m2Spawns === 0) {
            m2Spawns++
            return {
              launchNonce: freshM2A.launchNonce,
              observedIdentity: freshM2A,
              shutdown: async () => {}
            }
          }
          await prepareDaemonReplacement({
            runtimeDir: dir,
            socketPath,
            tokenPath,
            entryPath: '/entry',
            recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
            attributedReason: null,
            initialOwner: null,
            knownOwner,
            adoptionIdentity: null,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => {
              throw new Error('reprobe failed')
            },
            launchNonce: `r38-m2-B-${offsetMs}`,
            onIncumbentReplaced
          })
          m2Spawns++
          return { launchNonce: 'unexpected', shutdown: async () => {} }
        }
      })
      try {
        noteDaemonIncarnationObservedLive(spawnerM2, oldM2X)
        childM2X.emit('exit', 139, null)
        // Adapter auth remains stale oldM2X because freshM2A fails its first adapter hello.
        const respawnM2 = createCurrentDaemonRespawnHandler(spawnerM2, () => oldM2X)
        await respawnM2('daemon_died')
        expect(trackM2.mock.calls).toEqual([['died_respawn']])
        await writeFile(pidPath, '')
        await expect(respawnM2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
        expect(m2Guards).toEqual([oldM2X, freshM2A])
        expect(m2Spawns).toBe(1)
        expect(existsSync(pidPath)).toBe(true)
        expect(trackM2.mock.calls).toEqual([['died_respawn']])
      } finally {
        killM2.mockRestore()
        warnM2.mockRestore()
        trackM2.mockRestore()
        clearDaemonExitRecords()
      }
    }

    // Round 38 M3: Initial 'unknown' probe on non-idle pre-connect cleanup checks ESRCH for confirmed
    // adopted target A and invokes onTargetStopped BEFORE rejecting with DaemonEndpointOwnershipError.
    const deadAdoptedM3 = { pid: 9_340, startedAtMs: 1_000, launchNonce: 'r38-m3-adopted-A' }
    const killM3 = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    const probeM3 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('unknown')
    let m3Stopped = 0
    try {
      await expect(
        probePreConnectCleanupResult({
          socketPath,
          pidPath,
          idleOnly: false,
          idleErrorExitWaitMs: 50,
          expectedOwner: deadAdoptedM3,
          expectedOwnerPid: deadAdoptedM3.pid,
          observedPid: deadAdoptedM3.pid,
          preProbeLegacyPid: null,
          options: {
            waitForProcessExit: true,
            onTargetStopped: () => {
              m3Stopped++
            }
          }
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(m3Stopped).toBe(1)
    } finally {
      killM3.mockRestore()
      probeM3.mockRestore()
    }

    // Round 39 gap: Failed restart health check calls disconnectOnly() on the replacement adapter, whose
    // shutdownIfIdle reply retires replacement B while B is still draining after unlinking artifacts.
    // The original adapter's next retry must keep knownOwner=B (refusing competing launch) until B exits,
    // without emitting false died_respawn telemetry for B.
    const oldRestartA = { pid: 9_350, startedAtMs: 1_000, launchNonce: 'r39-old-A' }
    const drainingReplB = { pid: 9_351, startedAtMs: 2_000, launchNonce: 'r39-draining-B' }
    await rm(pidPath, { force: true })
    let replBDead = false
    const killR39 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === oldRestartA.pid || (pid === drainingReplB.pid && replBDead)) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const warnR39 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackR39 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const r39Guards: unknown[] = []
    let r39Step = 0
    const spawnerR39 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        r39Step++
        if (r39Step === 1) {
          return {
            launchNonce: drainingReplB.launchNonce,
            observedIdentity: drainingReplB,
            shutdown: async () => {}
          }
        }
        r39Guards.push(knownOwner)
        const preserved = await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: null,
          knownOwner,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'r39-fresh-C',
          onIncumbentReplaced
        })
        if (preserved) {
          return preserved
        }
        return {
          launchNonce: 'r39-fresh-C',
          observedIdentity: { pid: 9_352, startedAtMs: 3_000, launchNonce: 'r39-fresh-C' },
          shutdown: async () => {}
        }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerR39, oldRestartA)
      noteDaemonIncarnationProvenStopped(spawnerR39, oldRestartA)
      const infoB = await spawnerR39.ensureRunning()
      noteDaemonIncarnationLeasedAtInit(spawnerR39, drainingReplB)
      const newAdapterB = createCurrentDaemonAdapter(spawnerR39, infoB, dir, join(dir, 'history'))
      vi.spyOn(newAdapterB['client'], 'isConnected').mockReturnValue(true)
      vi.spyOn(newAdapterB['client'], 'getDaemonIdentity').mockReturnValue(drainingReplB)
      vi.spyOn(newAdapterB['client'], 'request').mockResolvedValue({ retiring: true })
      vi.spyOn(newAdapterB['client'], 'disconnect').mockImplementation(() => {})
      await newAdapterB.disconnectOnly()

      const origRespawn = createCurrentDaemonRespawnHandler(spawnerR39, () => oldRestartA)
      await expect(origRespawn('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await expect(origRespawn('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(r39Guards).toEqual([drainingReplB, drainingReplB])
      expect(trackR39).not.toHaveBeenCalled()

      replBDead = true
      await origRespawn('daemon_died')
      expect(r39Guards).toEqual([drainingReplB, drainingReplB, drainingReplB])
      expect(trackR39).not.toHaveBeenCalled()
    } finally {
      killR39.mockRestore()
      warnR39.mockRestore()
      trackR39.mockRestore()
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
