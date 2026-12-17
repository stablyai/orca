import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const trackMock = vi.hoisted(() => vi.fn())
vi.mock('../../../telemetry/client', () => ({
  track: trackMock
}))

import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { createPreservedDaemonHandle } from '../../launch/daemon-preserved-handle'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { createCurrentDaemonRespawnHandler } from './daemon-current-adapter'

const id = (pid: number, startedAtMs: number, launchNonce: string): DaemonEndpointIdentity => ({
  pid,
  startedAtMs,
  launchNonce
})

const DIED_EVENT = [
  'daemon_lifecycle',
  { transition: 'retired', reason: 'died_respawn', live_session_count_bucket: 'unknown' }
]

describe('intentional daemon replacement settlement invariants', () => {
  const dirs: string[] = []

  afterEach(() => {
    trackMock.mockReset()
    clearDaemonExitRecords()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('defers inferred self-retirement to settlement, classifies clean takeover vs crash, scopes acks to owner, and survives >60s throttle delay', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-r13-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let clockMs = 100_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clockMs)
    try {
      // 1) Code 139 arriving DURING successor launch (after absent-endpoint preflight) emits ONLY died_respawn
      // and consumes code 139 on BOTH launch success and launch failure.
      for (const failLaunch of [false, true]) {
        trackMock.mockClear()
        const subDir = mkdtempSync(join(tmpdir(), `orca-r13-late139-${failLaunch}-`))
        dirs.push(subDir)
        const idA = id(9101, clockMs, `late139-A-${failLaunch}`)
        const idB = id(9102, clockMs + 500, `late139-B-${failLaunch}`)
        const childA = new EventEmitter()
        let step = 0
        const s = new DaemonSpawner({
          runtimeDir: subDir,
          launcher: async (
            socketPath,
            tokenPath,
            _pidPath,
            launchNonce,
            _sig,
            _owner,
            _cancel,
            replaceReason,
            onIncumbentReplaced
          ) => {
            step++
            if (step === 1) {
              watchLaunchedDaemonExit(childA, idA)
              return {
                launchNonce: idA.launchNonce,
                observedIdentity: idA,
                shutdown: async () => {}
              }
            }
            await prepareDaemonReplacement({
              runtimeDir: subDir,
              socketPath,
              tokenPath,
              entryPath: join(subDir, 'entry.js'),
              recoveryDeadlineMs: clockMs + 10_000,
              attributedReason: replaceReason ?? null,
              initialOwner: null,
              adoptionIdentity: null,
              releaseAdoptionClient: () => {},
              takeAdoptionClient: () => null,
              preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
              launchNonce: launchNonce ?? 'late139-next',
              onIncumbentReplaced
            })
            childA.emit('exit', 139, null)
            if (failLaunch) {
              throw new Error('successor launch failed')
            }
            return {
              launchNonce: idB.launchNonce,
              observedIdentity: idB,
              shutdown: async () => {}
            }
          }
        })
        await s.ensureRunning()
        warnSpy.mockClear()
        const respawn = createCurrentDaemonRespawnHandler(s, () => idA)
        await (failLaunch
          ? expect(respawn('stale_bundle')).rejects.toThrow('successor launch failed')
          : respawn('stale_bundle'))
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 9101, code 139) — respawning'
        )
        expect(takeLastDaemonExit(clockMs, idA)).toBeNull()
      }

      // 2) Clean code-0 self-retirement followed by adopting healthy B without any stop request emits 0 died_respawn;
      // abnormal code-139 exit followed by adopting healthy B emits 1 died_respawn consuming code 139.
      for (const exitCode of [0, 139]) {
        trackMock.mockClear()
        const idA = id(9201, clockMs, `takeover-A-${exitCode}`)
        const idB = id(9202, clockMs + 500, `takeover-B-${exitCode}`)
        const childA = new EventEmitter()
        let step = 0
        const s = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async () => {
            step++
            if (step === 1) {
              watchLaunchedDaemonExit(childA, idA)
              return {
                launchNonce: idA.launchNonce,
                observedIdentity: idA,
                shutdown: async () => {}
              }
            }
            return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idB)
          }
        })
        await s.ensureRunning()
        childA.emit('exit', exitCode, null)
        warnSpy.mockClear()
        const respawn = createCurrentDaemonRespawnHandler(s, () => idA)
        await respawn('stale_bundle')
        if (exitCode === 0) {
          expect(trackMock).not.toHaveBeenCalled()
        } else {
          expect(trackMock.mock.calls).toEqual([DIED_EVENT])
          expect(warnSpy).toHaveBeenCalledWith(
            '[daemon] Daemon process died (pid 9201, code 139) — respawning'
          )
        }
        expect(takeLastDaemonExit(clockMs, idA)).toBeNull()
      }

      // 3) Confirmed A crash (139, arriving either before preflight or during C launch) when preflight instead
      // acknowledges B's shutdown: preserves A's died_respawn (consuming code 139).
      for (const lateExit of [false, true]) {
        trackMock.mockClear()
        const idA = id(9301, clockMs, `other-ack-A-${lateExit}`)
        const idB = id(9302, clockMs + 500, `other-ack-B-${lateExit}`)
        const idC = id(9303, clockMs + 1_000, `other-ack-C-${lateExit}`)
        const childA = new EventEmitter()
        let step = 0
        const s = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
            step++
            if (step === 1) {
              watchLaunchedDaemonExit(childA, idA)
              return {
                launchNonce: idA.launchNonce,
                observedIdentity: idA,
                shutdown: async () => {}
              }
            }
            onIncumbentReplaced?.(idB)
            if (lateExit) {
              childA.emit('exit', 139, null)
            }
            return {
              launchNonce: idC.launchNonce,
              observedIdentity: idC,
              shutdown: async () => {}
            }
          }
        })
        await s.ensureRunning()
        if (!lateExit) {
          childA.emit('exit', 139, null)
        }
        warnSpy.mockClear()
        const respawn = createCurrentDaemonRespawnHandler(s, () => idA)
        await respawn('stale_bundle')
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 9301, code 139) — respawning'
        )
        expect(takeLastDaemonExit(clockMs, idA)).toBeNull()
      }

      // 4) Throttled confirmed crash (code 139) followed by intentional retry 60,001 ms later (past diagnostic TTL):
      // emits ONLY died_respawn (0 stale_bundle) and still logs code 139.
      trackMock.mockClear()
      const ttlDir = mkdtempSync(join(tmpdir(), 'orca-r13-ttl-'))
      dirs.push(ttlDir)
      const idTtlA = id(9401, clockMs, 'ttl-A')
      const idTtlB = id(9402, clockMs + 61_000, 'ttl-B')
      const childTtlA = new EventEmitter()
      let ttlStep = 0
      const ttlSpawner = new DaemonSpawner({
        runtimeDir: ttlDir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 1,
          windowMs: 60_000,
          now: () => clockMs
        }),
        launcher: async (
          socketPath,
          tokenPath,
          _pidPath,
          launchNonce,
          _sig,
          _owner,
          _cancel,
          replaceReason,
          onIncumbentReplaced
        ) => {
          ttlStep++
          if (ttlStep === 1) {
            watchLaunchedDaemonExit(childTtlA, idTtlA)
            return {
              launchNonce: idTtlA.launchNonce,
              observedIdentity: idTtlA,
              shutdown: async () => {}
            }
          }
          await prepareDaemonReplacement({
            runtimeDir: ttlDir,
            socketPath,
            tokenPath,
            entryPath: join(ttlDir, 'entry.js'),
            recoveryDeadlineMs: clockMs + 10_000,
            attributedReason: replaceReason ?? null,
            initialOwner: null,
            adoptionIdentity: null,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
            launchNonce: launchNonce ?? 'ttl-next',
            onIncumbentReplaced
          })
          return {
            launchNonce: idTtlB.launchNonce,
            observedIdentity: idTtlB,
            shutdown: async () => {}
          }
        }
      })
      await ttlSpawner.ensureRunning()
      childTtlA.emit('exit', 139, null)
      const ttlRespawn = createCurrentDaemonRespawnHandler(ttlSpawner, () => idTtlA)
      await expect(ttlRespawn('stale_bundle')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      expect(trackMock).not.toHaveBeenCalled()

      clockMs += 60_001
      warnSpy.mockClear()
      await ttlRespawn('stale_bundle')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9401, code 139) — respawning'
      )
      expect(takeLastDaemonExit(clockMs, idTtlA)).toBeNull()
    } finally {
      nowSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
