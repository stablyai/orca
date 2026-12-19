import { EventEmitter } from 'node:events'
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as incarnation from '../../endpoint/identity/daemon-endpoint-incarnation'
import * as incarnationEvidence from '../../endpoint/identity/daemon-incarnation-evidence'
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
  getKnownGuardOwner,
  isDaemonIncarnationProvenStopped,
  noteDaemonIncarnationLeasedAtInit,
  noteDaemonIncarnationObservedLive,
  noteDaemonIncarnationProvenStopped,
  noteDaemonIncarnationStoppedByRestart,
  noteDaemonShutdownDispatched,
  noteDaemonUnprovenLiveOwner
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

// A signal-live PID alone proves nothing; argv and start time identify the live daemon.
const proveSignalLivePidsAreDaemons = () => {
  const spies = [
    vi.spyOn(pidIdentity, 'inspectDaemonProcessIdentity').mockResolvedValue('match'),
    vi.spyOn(incarnationEvidence, 'probeDaemonProcessIdentity').mockResolvedValue({
      state: 'present',
      reason: 'macos_identity_match',
      evidenceSources: ['process_command_line']
    })
  ]
  return { mockRestore: () => spies.forEach((spy) => spy.mockRestore()) }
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
    const identityH1 = proveSignalLivePidsAreDaemons()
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
      identityH1.mockRestore()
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
      const identityM2 = proveSignalLivePidsAreDaemons()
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
        identityM2.mockRestore()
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
    const identityR39 = proveSignalLivePidsAreDaemons()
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
      identityR39.mockRestore()
      warnR39.mockRestore()
      trackR39.mockRestore()
    }

    // Round 40 H1: Confirmed manual retry for old A (restartOwnerStopped: true) after replacement B failed
    // health and accepted idle retirement keeps knownOwner=B through preflight while B is still draining.
    const r40OldA = { pid: 9_360, startedAtMs: 1_000, launchNonce: 'r40-h1-old-A' }
    const r40DrainB = { pid: 9_361, startedAtMs: 2_000, launchNonce: 'r40-h1-drain-B' }
    await rm(pidPath, { force: true })
    let r40BDead = false
    const killR40H1 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === r40OldA.pid || (pid === r40DrainB.pid && r40BDead)) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const identityR40H1 = proveSignalLivePidsAreDaemons()
    const spawnerR40H1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => ({
        launchNonce: r40DrainB.launchNonce,
        observedIdentity: r40DrainB,
        shutdown: async () => {}
      })
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerR40H1, r40OldA)
      noteDaemonIncarnationProvenStopped(spawnerR40H1, r40OldA)
      const info40B = await spawnerR40H1.ensureRunning()
      noteDaemonIncarnationLeasedAtInit(spawnerR40H1, r40DrainB)
      const adapter40B = createCurrentDaemonAdapter(
        spawnerR40H1,
        info40B,
        dir,
        join(dir, 'history')
      )
      vi.spyOn(adapter40B['client'], 'isConnected').mockReturnValue(true)
      vi.spyOn(adapter40B['client'], 'getDaemonIdentity').mockReturnValue(r40DrainB)
      vi.spyOn(adapter40B['client'], 'request').mockResolvedValue({ retiring: true })
      vi.spyOn(adapter40B['client'], 'disconnect').mockImplementation(() => {})
      await adapter40B.disconnectOnly()

      const manualGuard = getKnownGuardOwner(spawnerR40H1, r40OldA)
      expect(manualGuard).toEqual(r40DrainB)
      spawnerR40H1.resetHandle()
      await expect(
        prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: null,
          restartOwner: r40OldA,
          restartOwnerStopped: true,
          knownOwner: manualGuard,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'r40-h1-C'
        })
      ).rejects.toThrow('could not be confirmed stopped')

      // Once B exits (ESRCH), confirmed manual retry for old A proceeds cleanly to launch C.
      r40BDead = true
      expect(
        await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: null,
          restartOwner: r40OldA,
          restartOwnerStopped: true,
          knownOwner: getKnownGuardOwner(spawnerR40H1, r40OldA),
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'r40-h1-C'
        })
      ).toBeNull()
    } finally {
      killR40H1.mockRestore()
      identityR40H1.mockRestore()
    }

    // Round 40 H2: Automatic retry observes still-live B captured ONLY by preflight (pidPath vanishes after
    // reprobe fails) -> next automatic retry retains knownOwner=B and refuses launching C while B is live.
    const r40PreflightB = { pid: 9_370, startedAtMs: 2_000, launchNonce: 'r40-h2-preflight-B' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, r40PreflightB)
    let r40H2Dead = false
    const killR40H2 = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (r40H2Dead) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    const identityR40H2 = proveSignalLivePidsAreDaemons()
    const warnR40H2 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r40H2Guards: unknown[] = []
    let r40H2Spawns = 0
    const spawnerR40H2 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        r40H2Guards.push(knownOwner)
        const preserved = await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: existsSync(pidPath) ? r40PreflightB : null,
          knownOwner,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'r40-h2-C',
          onIncumbentReplaced
        })
        if (preserved) {
          return preserved
        }
        r40H2Spawns++
        return {
          launchNonce: 'r40-h2-C',
          observedIdentity: { pid: 9_371, startedAtMs: 3_000, launchNonce: 'r40-h2-C' },
          shutdown: async () => {}
        }
      }
    })
    try {
      const respawnR40H2 = createCurrentDaemonRespawnHandler(spawnerR40H2, () => null)
      await expect(respawnR40H2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      // B's PID record vanishes while B is still live/EPERM.
      await rm(pidPath, { force: true })
      await expect(respawnR40H2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(r40H2Guards).toEqual([null, r40PreflightB])
      expect(r40H2Spawns).toBe(0)
      // Once B exits (ESRCH), retry spawns C cleanly.
      r40H2Dead = true
      await respawnR40H2('daemon_died')
      expect(r40H2Spawns).toBe(1)
    } finally {
      killR40H2.mockRestore()
      identityR40H2.mockRestore()
      warnR40H2.mockRestore()
    }

    // Round 40 M1: After telemetry consumes watched exit 139 for A and an unrelated process reuses A's PID,
    // manual restart cleanup with targetConfirmedExited from provenStoppedKeys succeeds immediately when both
    // socket and pidPath are missing (no 5-second timeout).
    const r40ReusedA = { pid: 9_380, startedAtMs: 1_000, launchNonce: 'r40-m1-reused-A' }
    const childR40A = new EventEmitter()
    watchLaunchedDaemonExit(childR40A, r40ReusedA)
    await rm(pidPath, { force: true })
    const killR40M1 = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const warnR40M1 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackR40M1 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const probeR40M1 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    const spawnerR40M1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        throw new DaemonEndpointOwnershipError('transient refusal')
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerR40M1, r40ReusedA)
      childR40A.emit('exit', 139, null)
      const respawnR40M1 = createCurrentDaemonRespawnHandler(spawnerR40M1, () => r40ReusedA)
      await expect(respawnR40M1('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(takeLastDaemonExit(undefined, r40ReusedA)).toBeNull()
      expect(isDaemonIncarnationProvenStopped(spawnerR40M1, r40ReusedA)).toBe(true)

      let m1Stopped = 0
      const res = await probePreConnectCleanupResult({
        socketPath,
        pidPath,
        idleOnly: false,
        idleErrorExitWaitMs: 50,
        expectedOwner: r40ReusedA,
        expectedOwnerPid: r40ReusedA.pid,
        observedPid: r40ReusedA.pid,
        preProbeLegacyPid: null,
        options: {
          waitForProcessExit: true,
          targetConfirmedExited: isDaemonIncarnationProvenStopped(spawnerR40M1, r40ReusedA),
          onTargetStopped: () => {
            m1Stopped++
          }
        }
      })
      expect(res).toEqual({ cleaned: true, killedCount: 0 })
      expect(m1Stopped).toBe(1)
    } finally {
      killR40M1.mockRestore()
      warnR40M1.mockRestore()
      trackR40M1.mockRestore()
      probeR40M1.mockRestore()
      clearDaemonExitRecords()
    }

    // Round 41 H1: Late failed reprobe of older A must NOT bump A above B authenticated during the wait,
    // so after A exits, B remains the active guard owner.
    const r41A = { pid: 9_390, startedAtMs: 2_000, launchNonce: 'r41-h1-A' }
    const r41B = { pid: 9_391, startedAtMs: 1_500, launchNonce: 'r41-h1-B' }
    const spawnerR41H1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => ({ shutdown: async () => {} })
    })
    noteDaemonIncarnationObservedLive(spawnerR41H1, r41A)
    noteDaemonIncarnationObservedLive(spawnerR41H1, r41B)
    // Late failed reprobe reports older A as unprovenLiveOwner; B must stay ahead of A.
    noteDaemonUnprovenLiveOwner(spawnerR41H1, r41A)
    expect(getKnownGuardOwner(spawnerR41H1, r41A)).toEqual(r41B)
    noteDaemonIncarnationProvenStopped(spawnerR41H1, r41A)
    expect(getKnownGuardOwner(spawnerR41H1, r41A)).toEqual(r41B)

    // Round 41 H2: PID reads [missing, missing, B] in killStaleDaemon mismatch retain B via observedLiveOwner
    // so a subsequent missing-endpoint retry still guards B.
    const r41DiscB = { pid: 9_392, startedAtMs: 2_000, launchNonce: 'r41-h2-B' }
    await rm(pidPath, { force: true })
    const killR41H2 = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const identityR41H2 = proveSignalLivePidsAreDaemons()
    const warnR41H2 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r41H2Guards: unknown[] = []
    let r41H2Calls = 0
    const readPidSpy = vi
      .spyOn(incarnation, 'readDaemonPidRecordAsync')
      .mockImplementation(async () => {
        if (r41H2Calls === 1 && !existsSync(pidPath)) {
          publishDaemonPidFile(pidPath, r41DiscB)
        }
        return null
      })
    const spawnerR41H2 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        r41H2Calls++
        r41H2Guards.push(knownOwner)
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
          launchNonce: 'r41-h2-C',
          onIncumbentReplaced
        })
        return preserved ?? { launchNonce: 'r41-h2-C', shutdown: async () => {} }
      }
    })
    try {
      const respawnR41H2 = createCurrentDaemonRespawnHandler(spawnerR41H2, () => null)
      await expect(respawnR41H2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await rm(pidPath, { force: true })
      await expect(respawnR41H2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(r41H2Guards).toEqual([null, r41DiscB])
    } finally {
      readPidSpy.mockRestore()
      killR41H2.mockRestore()
      identityR41H2.mockRestore()
      warnR41H2.mockRestore()
    }

    // Round 41 M1: PID reads [missing, B] for authenticated live B followed by a failed direct reprobe
    // throws DaemonEndpointOwnershipError (not raw transport error) and emits NO died_respawn.
    const r41LiveB = { pid: 9_395, startedAtMs: 2_000, launchNonce: 'r41-m1-B' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, r41LiveB)
    const warnR41M1 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackR41M1 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const spawnerR41M1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        const preserved = await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: null,
          knownOwner,
          adoptionIdentity: r41LiveB,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('ECONNRESET transport boom')
          },
          launchNonce: 'r41-m1-C',
          onIncumbentReplaced
        })
        return preserved ?? { launchNonce: 'r41-m1-C', shutdown: async () => {} }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerR41M1, r41LiveB)
      const respawnR41M1 = createCurrentDaemonRespawnHandler(spawnerR41M1, () => r41LiveB)
      await expect(respawnR41M1('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(trackR41M1).not.toHaveBeenCalled()
    } finally {
      warnR41M1.mockRestore()
      trackR41M1.mockRestore()
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
