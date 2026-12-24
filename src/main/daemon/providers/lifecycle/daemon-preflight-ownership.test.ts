import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as systemBoot from '../../../system/system-boot'
import * as incarnationEvidence from '../../endpoint/identity/daemon-incarnation-evidence'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import * as processIdentityQuery from '../../endpoint/identity/daemon-process-identity-query'
import * as endpointProbe from '../../endpoint/publication/daemon-endpoint-probe'
import {
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
import { probePreConnectCleanupResult } from '../../launch/daemon-cleanup-probes'
import * as daemonHealth from '../../health/daemon-health'
import * as endpointAdoption from '../../launch/daemon-endpoint-adoption'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import * as launchPaths from '../../launch/daemon-launch-paths'
import * as launchedChild from '../../launch/daemon-launched-child'
import { createOutOfProcessLauncher } from '../../launch/daemon-out-of-process-launcher'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { assertNoLiveGuardBeforeSpawn } from '../../launch/daemon-preflight-guard'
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
  getKnownGuardOwner,
  noteDaemonIncarnationObservedLive,
  noteDaemonIncarnationProvenStopped,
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
          { startedAtMs: 1_000 },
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
    const identityM3Live = proveSignalLivePidsAreDaemons()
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
      identityM3Live.mockRestore()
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
    const identityKillH2 = proveSignalLivePidsAreDaemons()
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
      identityKillH2.mockRestore()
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
    const identityKill37 = proveSignalLivePidsAreDaemons()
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
      identityKill37.mockRestore()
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

      // M1(b): preflight with live B incumbent and ESRCH dead restartOwner A notifies A absent and retains live B before throwing.
      const m1bCalls: {
        id: unknown
        confirmedAbsentOnly?: boolean
        unprovenLiveOwner?: boolean
      }[] = []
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
            m1bCalls.push({
              id,
              ...(details?.confirmedAbsentOnly ? { confirmedAbsentOnly: true } : {}),
              ...(details?.unprovenLiveOwner ? { unprovenLiveOwner: true } : {})
            })
          }
        })
      ).rejects.toThrow('requires a new confirmation')
      expect(m1bCalls).toEqual([
        { id: deadA37, confirmedAbsentOnly: true },
        { id: liveB37, unprovenLiveOwner: true }
      ])
    } finally {
      killM1.mockRestore()
      probeMissing.mockRestore()
    }

    // Round 41 H3: Ready child B surviving an ordinary adoption lease failure notifies unprovenLiveOwner
    // so subsequent missing-endpoint retries still guard B instead of launching a competing daemon C.
    await rm(pidPath, { force: true })
    const liveChildB = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const r41ChildB = { pid: liveChildB.pid!, startedAtMs: 2_000, launchNonce: 'r41-h3-child-B' }
    const launchSpy = vi
      .spyOn(launchedChild, 'launchDaemonChild')
      .mockResolvedValue({ child: liveChildB, identity: r41ChildB })
    const leaseSpy = vi
      .spyOn(endpointAdoption, 'holdDaemonAdoptionLease')
      .mockRejectedValueOnce(new Error('transient lease hello timeout'))
    const h3Launcher = createOutOfProcessLauncher(dir)
    const h3ReplacedCalls: { id: unknown; unprovenLiveOwner?: boolean }[] = []
    try {
      await expect(
        h3Launcher(
          socketPath,
          tokenPath,
          pidPath,
          r41ChildB.launchNonce,
          undefined,
          undefined,
          undefined,
          undefined,
          (id, details) => {
            h3ReplacedCalls.push({ id, unprovenLiveOwner: details?.unprovenLiveOwner })
          }
        )
      ).rejects.toThrow('transient lease hello timeout')
      expect(h3ReplacedCalls).toEqual([{ id: r41ChildB, unprovenLiveOwner: true }])
    } finally {
      launchSpy.mockRestore()
      leaseSpy.mockRestore()
      if (liveChildB.exitCode === null && liveChildB.signalCode === null) {
        const exited = new Promise<void>((resolve) => liveChildB.once('exit', () => resolve()))
        liveChildB.kill('SIGKILL')
        await exited
      }
    }

    // Round 42 (1): Manual cleanup seeing live B after A exited notifies onLiveOwnerObserved(B)
    // and rejects with DaemonEndpointOwnershipError instead of losing B if pidPath then vanishes.
    const r42DeadA = { pid: 9_401, startedAtMs: 1_000, launchNonce: 'r42-dead-A' }
    const r42LiveB = { pid: 9_402, startedAtMs: 2_000, launchNonce: 'r42-live-B' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, r42LiveB)
    const killR421 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === r42DeadA.pid) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const probeR421 = vi.spyOn(endpointProbe, 'probeSocketConnect').mockResolvedValue('missing')
    const r42Observed: unknown[] = []
    let r42Stopped = 0
    try {
      await expect(
        probePreConnectCleanupResult({
          socketPath,
          pidPath,
          idleOnly: false,
          idleErrorExitWaitMs: 50,
          expectedOwner: r42DeadA,
          expectedOwnerPid: r42DeadA.pid,
          observedPid: r42DeadA.pid,
          preProbeLegacyPid: null,
          options: {
            waitForProcessExit: true,
            onTargetStopped: () => void r42Stopped++,
            onLiveOwnerObserved: (owner) => void r42Observed.push(owner)
          }
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(r42Stopped).toBe(1)
      expect(r42Observed).toEqual([expect.objectContaining(r42LiveB)])
    } finally {
      killR421.mockRestore()
      probeR421.mockRestore()
    }

    // Round 42 (2): Previously unseen PID-only A fails reprobe AFTER B authenticates mid-wait;
    // B stays ranked ahead of A, and even after A exits B remains the active guard owner.
    const r42UnseenA = { pid: 9_410, startedAtMs: 2_000, launchNonce: 'r42-unseen-A' }
    const r42AuthB = { pid: 9_411, startedAtMs: 1_500, launchNonce: 'r42-auth-B' }
    const guardDir = await mkdtemp(join(dir, 'guard-'))
    publishDaemonPidFile(getDaemonPidPath(guardDir), r42UnseenA)
    const identityKillR422 = proveSignalLivePidsAreDaemons()
    const killR422 = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    const warnR422 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const spawnerR422 = new DaemonSpawner({
      runtimeDir: guardDir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        await prepareDaemonReplacement({
          runtimeDir: guardDir,
          socketPath: getDaemonSocketPath(guardDir),
          tokenPath: getDaemonTokenPath(guardDir),
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: r42UnseenA,
          knownOwner,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            // B authenticates directly while reprobe for unseen A is in flight!
            noteDaemonIncarnationObservedLive(spawnerR422, r42AuthB)
            throw new Error('reprobe failed')
          },
          launchNonce: 'r42-next',
          onIncumbentReplaced
        })
        throw new Error('unexpected spawn')
      }
    })
    try {
      const respawnR422 = createCurrentDaemonRespawnHandler(spawnerR422, () => null)
      await expect(respawnR422('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(getKnownGuardOwner(spawnerR422, null)).toEqual(r42AuthB)
      noteDaemonIncarnationProvenStopped(spawnerR422, r42UnseenA)
      expect(getKnownGuardOwner(spawnerR422, null)).toEqual(r42AuthB)
    } finally {
      killR422.mockRestore()
      identityKillR422.mockRestore()
      warnR422.mockRestore()
      cleanupRelocatedSocketDir(guardDir)
    }

    // Round 42 (3): B authenticates mid-health-probe AFTER caller guard snapshot -> launcher rechecks
    // getKnownOwner before spawning and refuses with DaemonEndpointOwnershipError instead of launching C.
    const r42MidB = { pid: 9_420, startedAtMs: 2_000, launchNonce: 'r42-mid-B' }
    await rm(pidPath, { force: true })
    const identityKillR423 = proveSignalLivePidsAreDaemons()
    const killR423 = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const healthR423 = vi.spyOn(daemonHealth, 'checkDaemonHealth').mockResolvedValue('unreachable')
    const sessionsR423 = vi.spyOn(launchPaths, 'getAliveDaemonSessionCount').mockResolvedValue(null)
    const spawnR423 = vi.spyOn(launchedChild, 'launchDaemonChild')
    const spawnerR423 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: createOutOfProcessLauncher(dir)
    })
    healthR423.mockImplementationOnce(async () => {
      noteDaemonIncarnationObservedLive(spawnerR423, r42MidB)
      return 'unreachable'
    })
    try {
      const respawnR423 = createCurrentDaemonRespawnHandler(spawnerR423, () => null)
      await expect(respawnR423('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(spawnR423).not.toHaveBeenCalled()
    } finally {
      killR423.mockRestore()
      identityKillR423.mockRestore()
      healthR423.mockRestore()
      sessionsR423.mockRestore()
      spawnR423.mockRestore()
    }

    // Round 42 (4): Ready child B cleanup throws EPERM -> launcher still records unprovenLiveOwner(B).
    await rm(pidPath, { force: true })
    const liveChildR42 = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const r42ChildB = { pid: liveChildR42.pid!, startedAtMs: 2_000, launchNonce: 'r42-h4-B' }
    const launchR424 = vi
      .spyOn(launchedChild, 'launchDaemonChild')
      .mockResolvedValue({ child: liveChildR42, identity: r42ChildB })
    const leaseR424 = vi
      .spyOn(endpointAdoption, 'holdDaemonAdoptionLease')
      .mockRejectedValueOnce(new DaemonEndpointOwnershipError('lease mismatch'))
    const cleanupR424 = vi
      .spyOn(launchedChild, 'cleanupFailedChildLease')
      .mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }))
    const r424Calls: { id: unknown; unprovenLiveOwner?: boolean }[] = []
    try {
      await expect(
        createOutOfProcessLauncher(dir)(
          socketPath,
          tokenPath,
          pidPath,
          r42ChildB.launchNonce,
          undefined,
          undefined,
          undefined,
          undefined,
          (id, details) =>
            void r424Calls.push({ id, unprovenLiveOwner: details?.unprovenLiveOwner })
        )
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(r424Calls).toEqual([{ id: r42ChildB, unprovenLiveOwner: true }])
    } finally {
      launchR424.mockRestore()
      leaseR424.mockRestore()
      cleanupR424.mockRestore()
      if (liveChildR42.exitCode === null && liveChildR42.signalCode === null) {
        liveChildR42.kill('SIGKILL')
      }
    }

    // Round 42 (5): Direct preserveDaemon ENOENT after 2-session count retains preflight-only B on retry
    // and emits NO false died_respawn for authenticated live B.
    const r42BusyB = { pid: 9_430, startedAtMs: 2_000, launchNonce: 'r42-busy-B' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, r42BusyB)
    const healthR425 = vi.spyOn(daemonHealth, 'checkDaemonHealth').mockResolvedValue('unreachable')
    const sessionsR425 = vi.spyOn(launchPaths, 'getAliveDaemonSessionCount').mockResolvedValue(2)
    const warnR425 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackR425 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const spawnerR425 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _r, _c, _rr, onIncumbentReplaced, knownOwner) => {
        const preserved = await prepareDaemonReplacement({
          runtimeDir: dir,
          socketPath,
          tokenPath,
          entryPath: '/entry',
          recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
          attributedReason: null,
          initialOwner: r42BusyB,
          knownOwner,
          adoptionIdentity: null,
          releaseAdoptionClient: () => {},
          takeAdoptionClient: () => null,
          preserveDaemon: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          },
          launchNonce: 'r42-busy-next',
          onIncumbentReplaced
        })
        return preserved ?? { launchNonce: 'unexpected', shutdown: async () => {} }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerR425, r42BusyB)
      const respawnR425 = createCurrentDaemonRespawnHandler(spawnerR425, () => r42BusyB)
      await expect(respawnR425('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(trackR425).not.toHaveBeenCalled()
      expect(getKnownGuardOwner(spawnerR425, null)).toEqual(r42BusyB)
    } finally {
      healthR425.mockRestore()
      sessionsR425.mockRestore()
      warnR425.mockRestore()
      trackR425.mockRestore()
    }

    // Round 43 (1): assertNoLiveGuardBeforeSpawn clears dead X AND keeps looping to catch live B.
    const r43DeadX = { pid: 9_440, startedAtMs: 2_000, launchNonce: 'r43-dead-X' }
    const r43LiveB = { pid: 9_441, startedAtMs: 1_000, launchNonce: 'r43-live-B' }
    const spawnerR431 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => ({ shutdown: async () => {} })
    })
    noteDaemonIncarnationObservedLive(spawnerR431, r43LiveB)
    noteDaemonIncarnationObservedLive(spawnerR431, r43DeadX)
    const killR431 = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === r43DeadX.pid) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    try {
      expect(() =>
        assertNoLiveGuardBeforeSpawn(
          () => getKnownGuardOwner(spawnerR431, null),
          (id, d) => {
            if (id && d?.confirmedAbsentOnly) {
              noteDaemonIncarnationProvenStopped(spawnerR431, id)
            }
          }
        )
      ).toThrow(DaemonEndpointOwnershipError)
      expect(getKnownGuardOwner(spawnerR431, null)).toEqual(r43LiveB)
    } finally {
      killR431.mockRestore()
    }

    // Round 43 (2): launchDaemonChild runs beforeSpawn synchronously after async scope probe,
    // refusing to spawn a child when B authenticates during prep/scope probe.
    const r43ScopeB = { pid: 9_442, startedAtMs: 2_000, launchNonce: 'r43-scope-B' }
    const spawnerR432 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => ({ shutdown: async () => {} })
    })
    noteDaemonUnprovenLiveOwner(spawnerR432, r43ScopeB)
    const identityKillR432 = proveSignalLivePidsAreDaemons()
    const killR432 = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      await expect(
        launchedChild.launchDaemonChild({
          entryPath: '/entry',
          forkEntryPath: '/entry',
          userDataPath: dir,
          socketPath,
          tokenPath,
          pidPath,
          launchNonce: 'r43-scope-next',
          macosLoginSessionWatch: false,
          beforeSpawn: () =>
            assertNoLiveGuardBeforeSpawn(() => getKnownGuardOwner(spawnerR432, null))
        })
      ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
    } finally {
      killR432.mockRestore()
      identityKillR432.mockRestore()
    }

    // Round 43 (4): Adoption authenticated B while pidRecord is A -> failed reprobe retains only B;
    // an unverified PID record never becomes a launch guard.
    const r43AuthB = { pid: 9_445, startedAtMs: 2_000, launchNonce: 'r43-auth-B' }
    const r43PidA = { pid: 9_446, startedAtMs: 1_000, launchNonce: 'r43-pid-A' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, r43PidA)
    const r43Retained: unknown[] = []
    await expect(
      prepareDaemonReplacement({
        runtimeDir: dir,
        socketPath,
        tokenPath,
        entryPath: '/entry',
        recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
        attributedReason: null,
        initialOwner: r43AuthB,
        adoptionIdentity: r43AuthB,
        releaseAdoptionClient: () => {},
        takeAdoptionClient: () => null,
        preserveDaemon: async () => {
          throw new Error('reprobe failed')
        },
        launchNonce: 'r43-both-next',
        onIncumbentReplaced: (id, d) => {
          if (id && d?.unprovenLiveOwner) {
            r43Retained.push(id)
          }
        }
      })
    ).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
    expect(r43Retained).toEqual([r43AuthB])

    // Round 43 (5): Both PID reads and adoptionIdentity are null, 2 live sessions counted, preserveDaemon
    // throws ENOENT -> converted to DaemonEndpointOwnershipError so no false died_respawn emits for live B.
    const r43KnownB = { pid: 9_447, startedAtMs: 2_000, launchNonce: 'r43-known-B' }
    await rm(pidPath, { force: true })
    const healthR435 = vi.spyOn(daemonHealth, 'checkDaemonHealth').mockResolvedValue('unreachable')
    const sessionsR435 = vi.spyOn(launchPaths, 'getAliveDaemonSessionCount').mockResolvedValue(2)
    const warnR435 = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackR435 = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    const spawnerR435 = new DaemonSpawner({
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
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          },
          launchNonce: 'r43-enoent-next',
          onIncumbentReplaced
        })
        return preserved ?? { launchNonce: 'unexpected', shutdown: async () => {} }
      }
    })
    try {
      noteDaemonIncarnationObservedLive(spawnerR435, r43KnownB)
      const respawnR435 = createCurrentDaemonRespawnHandler(spawnerR435, () => r43KnownB)
      await expect(respawnR435('daemon_died')).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(trackR435).not.toHaveBeenCalled()
    } finally {
      healthR435.mockRestore()
      sessionsR435.mockRestore()
      warnR435.mockRestore()
      trackR435.mockRestore()
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
