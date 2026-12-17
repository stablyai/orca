import { EventEmitter } from 'node:events'
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as systemBoot from '../../../system/system-boot'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import * as processIdentityQuery from '../../endpoint/identity/daemon-process-identity-query'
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
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive,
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

it('preserves denied/unknown probes, keeps live owners across retries and reclaimed records, and accepts watched PID reuse', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-preflight-r36-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  const pidPath = getDaemonPidPath(dir)
  try {
    // M1: EPERM on signal 0 immediately returns 'unknown' without invoking ps (neither match nor mismatch).
    const killEpermM1 = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    const psEpermM1 = vi
      .spyOn(processIdentityQuery, 'getPsProcessIdentityAsync')
      .mockResolvedValue({
        commandLine: `orca-terminal-host --socket ${socketPath} --token ${tokenPath} --launch-nonce eperm-nonce`,
        startedAtMs: 1_000
      })
    try {
      expect(
        await pidIdentity.inspectDaemonProcessIdentity(
          2_147_483_647,
          socketPath,
          tokenPath,
          1_000,
          undefined,
          undefined,
          'eperm-nonce'
        )
      ).toBe('unknown')
      expect(psEpermM1).not.toHaveBeenCalled()
    } finally {
      killEpermM1.mockRestore()
      psEpermM1.mockRestore()
    }

    // M2: stale PID file with inspected ESRCH still refuses manual launch when final socket probe is 'unknown'.
    const deadM2 = { pid: 9_222, startedAtMs: 1_000, launchNonce: 'r36-m2-unknown-probe' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, deadM2)
    const killEsrchM2 = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    try {
      expect(
        await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
          expectedOwner: deadM2,
          requiredLaunchNonce: deadM2.launchNonce,
          probeEndpoint: async () => 'unknown'
        })
      ).toEqual({ killed: false, liveOwnerSurvived: true })
    } finally {
      killEsrchM2.mockRestore()
    }

    // H1 (watched clean PID reuse on missing pidPath): watched exit satisfies expectedOwner absence.
    const reusedA = { pid: 9_223, startedAtMs: 1_000, launchNonce: 'r36-h1-reused' }
    await rm(pidPath, { force: true })
    const reusedChild = new EventEmitter()
    watchLaunchedDaemonExit(reusedChild, reusedA)
    reusedChild.emit('exit', 0, null)
    const killReusedLive = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      let reusedAbsent = 0
      expect(
        await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
          expectedOwner: reusedA,
          requiredLaunchNonce: reusedA.launchNonce,
          probeEndpoint: async () => 'missing',
          onOwnerConfirmedAbsent: () => {
            reusedAbsent++
          }
        })
      ).toEqual({ killed: false, liveOwnerSurvived: false })
      expect(reusedAbsent).toBe(1)
    } finally {
      killReusedLive.mockRestore()
      clearDaemonExitRecords()
    }

    // Round 36 M3 + Round 37 H1: live approved A is NOT forgotten AND NOT reported absent when adoption
    // reads and reclaims a different previous-boot dead record X.
    const liveApprovedA = { pid: 9_230, startedAtMs: 2_000, launchNonce: 'r36-m3-live-A' }
    const deadPrevX = {
      pid: 9_231,
      startedAtMs: 1_000,
      launchNonce: 'r36-m3-prev-X',
      bootId: 'previous-boot'
    }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, deadPrevX)
    const bootSpy = vi.spyOn(systemBoot, 'readSystemBootId').mockResolvedValue('current-boot')
    const killM3Live = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const h1ReplacedCalls: unknown[] = []
    try {
      await expect(
        prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: deadPrevX,
          restartOwner: liveApprovedA,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'next-nonce',
          onIncumbentReplaced: (id, details) => {
            h1ReplacedCalls.push({ id, details })
          }
        })
      ).rejects.toThrow('could not be confirmed stopped')
      expect(h1ReplacedCalls).toEqual([])
    } finally {
      bootSpy.mockRestore()
      killM3Live.mockRestore()
    }

    // H2: two consecutive automatic recoveries with live/EPERM A and torn pidPath MUST NOT flush died_respawn
    // on the first ownership refusal, MUST preserve knownOwner=A and torn pidPath on the second call,
    // and MUST report & consume a real intervening exit 139 once A actually dies.
    const h2Owner = { pid: 9_240, startedAtMs: 1_000, launchNonce: 'r36-h2-live-A' }
    const h2Child = new EventEmitter()
    watchLaunchedDaemonExit(h2Child, h2Owner)
    await rm(pidPath, { force: true })
    await writeFile(pidPath, '')
    let h2Dead = false
    const killH2 = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (h2Dead) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    const warnH2 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackH2 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    let spawnCountH2 = 0
    const spawnerH2 = new DaemonSpawner({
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
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'h2-next',
          onIncumbentReplaced
        })
        if (preserved) {
          return preserved
        }
        spawnCountH2++
        return {
          launchNonce: 'h2-fresh-B',
          observedIdentity: { pid: 9_241, startedAtMs: 2_000, launchNonce: 'h2-fresh-B' },
          shutdown: async () => {}
        }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerH2, h2Owner)
      const respawnH2 = createCurrentDaemonRespawnHandler(spawnerH2, () => h2Owner)
      await expect(respawnH2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(trackH2).not.toHaveBeenCalled()
      expect(spawnCountH2).toBe(0)
      expect(existsSync(pidPath)).toBe(true)

      await expect(respawnH2('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(trackH2).not.toHaveBeenCalled()
      expect(spawnCountH2).toBe(0)
      expect(existsSync(pidPath)).toBe(true)

      // Now A genuinely crashes with exit 139 -> third call spawns B, emits died_respawn, and consumes exit 139.
      h2Dead = true
      h2Child.emit('exit', 139, null)
      await respawnH2('daemon_died')
      expect(spawnCountH2).toBe(1)
      expect(trackH2.mock.calls).toEqual([['died_respawn']])
      expect(takeLastDaemonExit(undefined, h2Owner)).toBeNull()
    } finally {
      killH2.mockRestore()
      warnH2.mockRestore()
      trackH2.mockRestore()
      clearDaemonExitRecords()
    }

    // Round 37 H2 + M2:
    // - H2: fresh handle A (failed first hello while authInc is still older X) stays the guard owner across
    //   consecutive refusals (never falls back to X or null) and preserves torn pidPath.
    // - M2: verified exit 139 on A flushes & consumes on an ordinary second DaemonEndpointOwnershipError.
    const oldX = { pid: 9_250, startedAtMs: 1_000, launchNonce: 'r37-old-X' }
    const freshA = { pid: 9_251, startedAtMs: 2_000, launchNonce: 'r37-fresh-A' }
    const childA37 = new EventEmitter()
    watchLaunchedDaemonExit(childA37, freshA)
    await rm(pidPath, { force: true })
    await writeFile(pidPath, '')
    let a37Dead = false
    const kill37 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === oldX.pid || (pid === freshA.pid && a37Dead)) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    const warn37 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const track37 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const seenGuards: unknown[] = []
    let r37LaunchStep = 0
    const spawner37 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        r37LaunchStep++
        if (r37LaunchStep === 1) {
          return {
            launchNonce: freshA.launchNonce,
            observedIdentity: freshA,
            shutdown: async () => {}
          }
        }
        seenGuards.push(knownOwner)
        if (a37Dead) {
          throw new DaemonEndpointOwnershipError('B took over endpoint')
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
          launchNonce: 'r37-next',
          onIncumbentReplaced
        })
        throw new Error('unexpected spawn reached')
      }
    })
    try {
      await spawner37.ensureRunning()
      // authInc stays oldX (freshA failed its first adapter hello).
      const respawn37 = createCurrentDaemonRespawnHandler(spawner37, () => oldX)
      await expect(respawn37('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      await expect(respawn37('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(seenGuards).toEqual([freshA, freshA])
      expect(track37).not.toHaveBeenCalled()
      expect(existsSync(pidPath)).toBe(true)

      // M2: freshA now crashes with code 139, and the next call ALSO rejects with ordinary ownership error ->
      // verified code 139 MUST flush & consume immediately.
      a37Dead = true
      childA37.emit('exit', 139, null)
      await expect(respawn37('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(track37.mock.calls).toEqual([['died_respawn']])
      expect(takeLastDaemonExit(undefined, freshA)).toBeNull()
    } finally {
      kill37.mockRestore()
      warn37.mockRestore()
      track37.mockRestore()
      clearDaemonExitRecords()
    }

    // Round 37 H3 + M1(a) + M1(b):
    // H3: non-idle waitForProcessExit with 'unknown' socket probe rejects with DaemonEndpointOwnershipError.
    const probeUnknown = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('unknown')
    try {
      await expect(
        probePreConnectCleanupResult({
          socketPath,
          pidPath,
          idleOnly: false,
          idleErrorExitWaitMs: 50,
          expectedOwner: freshA,
          expectedOwnerPid: freshA.pid,
          observedPid: freshA.pid,
          preProbeLegacyPid: null,
          options: { waitForProcessExit: true }
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
    } finally {
      probeUnknown.mockRestore()
    }

    // M1(a): non-idle waitForProcessExit with dead socket + live B in pidPath + ESRCH dead A notifies onTargetStopped
    // and rejects with DaemonEndpointOwnershipError.
    const liveB37 = { pid: 9_260, startedAtMs: 3_000, launchNonce: 'r37-live-B' }
    const deadA37 = { pid: 9_261, startedAtMs: 1_000, launchNonce: 'r37-dead-A' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, liveB37)
    const killM1 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === deadA37.pid) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const probeMissing = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    let m1aStopped = 0
    try {
      await expect(
        probePreConnectCleanupResult({
          socketPath,
          pidPath,
          idleOnly: false,
          idleErrorExitWaitMs: 50,
          expectedOwner: deadA37,
          expectedOwnerPid: deadA37.pid,
          observedPid: deadA37.pid,
          preProbeLegacyPid: null,
          options: {
            waitForProcessExit: true,
            onTargetStopped: () => {
              m1aStopped++
            }
          }
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(m1aStopped).toBe(1)

      // M1(b): preflight with live B incumbent and ESRCH dead restartOwner A notifies A absent before throwing.
      const m1bCalls: { id: unknown; confirmedAbsentOnly?: boolean }[] = []
      await expect(
        prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: liveB37,
          restartOwner: deadA37,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw new Error('reprobe failed')
          },
          launchNonce: 'next-nonce',
          onIncumbentReplaced: (id, details) => {
            m1bCalls.push({ id, confirmedAbsentOnly: details?.confirmedAbsentOnly })
          }
        })
      ).rejects.toThrow('requires a new confirmation')
      expect(m1bCalls).toEqual([{ id: deadA37, confirmedAbsentOnly: true }])
    } finally {
      killM1.mockRestore()
      probeMissing.mockRestore()
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})

it('preserves live guards across acked-unexited timeouts, unknown probes, PID reuse after watched death, reversed wall clocks, and ESRCH unknown-probe teardown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-preflight-r38-'))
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

    // Round 38 M1: Consuming watched exit 139 on ownership refusal retains exact exit proof so subsequent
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
      // Unrelated process now holds crashedM1A.pid (process.kill returns true), yet missing-endpoint retry succeeds.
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
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
