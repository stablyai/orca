import { EventEmitter } from 'node:events'
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as systemBoot from '../../../system/system-boot'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import * as processIdentityQuery from '../../endpoint/identity/daemon-process-identity-query'
import {
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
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
  noteDaemonIncarnationObservedLive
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

    // M3: live approved A is NOT forgotten when adoption reads and reclaims a different previous-boot dead record X.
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
          launchNonce: 'next-nonce'
        })
      ).rejects.toThrow('could not be confirmed stopped')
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
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})
