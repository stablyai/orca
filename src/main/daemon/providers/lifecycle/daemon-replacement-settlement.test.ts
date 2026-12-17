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
  acquireHostUninstallValidationFence,
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import {
  clearDaemonExitRecords,
  getDaemonExitClassification,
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
    clearHostQuitPending()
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

  it('retires superseded A on other-ack launch failure, defers inferred replacement across vetoes, distinguishes ordinary failure from abort, and keeps exit matching/LRU consistent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-r14-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let clockMs = 200_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clockMs)
    try {
      // 1) Clean adopted/code-0 A self-retires, preflight acknowledges B's shutdown, C fails to launch ->
      // automatic daemon_died retry MUST emit 0 phantom died_respawn for A.
      for (const emitCleanCode0BeforeRetry of [false, true]) {
        trackMock.mockClear()
        const idA = id(9501, clockMs, `sup-A-${emitCleanCode0BeforeRetry}`)
        const idB = id(9502, clockMs + 500, `sup-B-${emitCleanCode0BeforeRetry}`)
        const idC = id(9503, clockMs + 1_000, `sup-C-${emitCleanCode0BeforeRetry}`)
        const childA = new EventEmitter()
        let step = 0
        const s = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
            step++
            if (step === 1) {
              if (emitCleanCode0BeforeRetry) {
                watchLaunchedDaemonExit(childA, idA)
              }
              return {
                launchNonce: idA.launchNonce,
                observedIdentity: idA,
                shutdown: async () => {}
              }
            }
            if (step === 2) {
              onIncumbentReplaced?.(idB)
              throw new Error('launch C failed')
            }
            return { launchNonce: idC.launchNonce, observedIdentity: idC, shutdown: async () => {} }
          }
        })
        await s.ensureRunning()
        const respawn = createCurrentDaemonRespawnHandler(s, () => idA)
        await expect(respawn('stale_bundle')).rejects.toThrow('launch C failed')
        if (emitCleanCode0BeforeRetry) {
          childA.emit('exit', 0, null)
        }
        await respawn('daemon_died')
        expect(trackMock).not.toHaveBeenCalled()
      }

      // 2) Clean A inferred self-retirement during reversible quit / validation fence defers stale_bundle
      // and flushes it once vetoed on BOTH success and ordinary failure.
      for (const failOrdinary of [false, true]) {
        trackMock.mockClear()
        const idA = id(9601, clockMs, `veto-rep-A-${failOrdinary}`)
        const idB = id(9602, clockMs + 500, `veto-rep-B-${failOrdinary}`)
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
            onIncumbentReplaced?.(null)
            if (failOrdinary) {
              throw new Error('spawn EACCES')
            }
            return { launchNonce: idB.launchNonce, observedIdentity: idB, shutdown: async () => {} }
          }
        })
        await s.ensureRunning()
        childA.emit('exit', 0, null)
        const respawn = createCurrentDaemonRespawnHandler(s, () => idA)
        const releaseFence = failOrdinary ? acquireHostUninstallValidationFence() : undefined
        if (!failOrdinary) {
          markHostQuitPending()
        }
        await (failOrdinary
          ? expect(respawn('stale_bundle')).rejects.toThrow('spawn EACCES')
          : respawn('stale_bundle'))
        expect(trackMock).not.toHaveBeenCalled()
        if (releaseFence) {
          releaseFence()
        } else {
          clearHostQuitPending()
        }
        await Promise.resolve()
        await Promise.resolve()
        expect(trackMock.mock.calls).toEqual([
          [
            'daemon_lifecycle',
            expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
          ]
        ])
      }

      // 3) Confirmed code 139 overlapping uninstall validation with an UNRELATED ordinary launch error
      // (while launchSignal is aborted) MUST remain eligible and flush on validation veto.
      trackMock.mockClear()
      const idCrashA = id(9701, clockMs, 'val-crash-A')
      const childCrashA = new EventEmitter()
      let crashStep = 0
      let releaseValidation!: () => void
      const crashSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          crashStep++
          if (crashStep === 1) {
            watchLaunchedDaemonExit(childCrashA, idCrashA)
            return {
              launchNonce: idCrashA.launchNonce,
              observedIdentity: idCrashA,
              shutdown: async () => {}
            }
          }
          // Validation fence starts mid-launch (aborting launchSignal), then an unrelated spawn error throws.
          releaseValidation = acquireHostUninstallValidationFence()
          throw new Error('unrelated EACCES during launch')
        }
      })
      await crashSpawner.ensureRunning()
      childCrashA.emit('exit', 139, null)
      warnSpy.mockClear()
      const crashRespawn = createCurrentDaemonRespawnHandler(crashSpawner, () => idCrashA)
      await expect(crashRespawn('stale_bundle')).rejects.toThrow('unrelated EACCES during launch')
      expect(trackMock).not.toHaveBeenCalled()
      releaseValidation()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9701, code 139) — respawning'
      )

      // 4) Exit-record consistency: PID reuse returns newest TTL-bound exit for PID-only queries,
      // nonce match rejects conflicting startedAtMs, and reads refresh LRU recency.
      clearDaemonExitRecords()
      const oldReuse = id(9801, clockMs, 'reuse-old')
      const newReuse = id(9801, clockMs + 20_000, 'reuse-new')
      const cOld = new EventEmitter()
      watchLaunchedDaemonExit(cOld, oldReuse)
      cOld.emit('exit', 139, null)
      clockMs += 20_000
      const cNew = new EventEmitter()
      watchLaunchedDaemonExit(cNew, newReuse)
      cNew.emit('exit', 0, null)
      expect(getDaemonExitClassification(9801, clockMs)).toBe('clean')
      expect(getDaemonExitClassification({ pid: 9801 }, clockMs)).toBe('clean')
      expect(
        getDaemonExitClassification({ pid: 9801, launchNonce: 'reuse-old', startedAtMs: clockMs })
      ).toBe('unknown')
      expect(getDaemonExitClassification(oldReuse, clockMs)).toBe('abnormal')
      expect(takeLastDaemonExit(clockMs, { pid: 9801 })?.code).toBe(0)
      // PID-only query respects 60s TTL while identity-scoped query still resolves past TTL.
      expect(getDaemonExitClassification(oldReuse, clockMs + 60_001)).toBe('abnormal')

      // LRU recency refresh on read: entry #0 read before 64th insertion survives eviction while entry #1 evicts.
      clearDaemonExitRecords()
      const lruFirst = id(9900, clockMs, 'lru-0')
      const lruSecond = id(9901, clockMs, 'lru-1')
      for (let i = 0; i < 64; i++) {
        const c = new EventEmitter()
        watchLaunchedDaemonExit(c, id(9900 + i, clockMs, `lru-${i}`))
        c.emit('exit', 11, null)
      }
      expect(getDaemonExitClassification(lruFirst, clockMs)).toBe('abnormal')
      const cExtra = new EventEmitter()
      watchLaunchedDaemonExit(cExtra, id(9964, clockMs, 'lru-64'))
      cExtra.emit('exit', 11, null)
      expect(getDaemonExitClassification(lruFirst, clockMs)).toBe('abnormal')
      expect(getDaemonExitClassification(lruSecond, clockMs)).toBe('unknown')
    } finally {
      nowSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
