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
  DaemonEndpointOwnershipError,
  DaemonOperationCanceledError
} from '../../launch/daemon-endpoint-adoption'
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
import {
  createCurrentDaemonAdapter,
  createCurrentDaemonRespawnHandler
} from './daemon-current-adapter'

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
    const dir = mkdtempSync(join(tmpdir(), 'topo-death-r13-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let clockMs = 100_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clockMs)
    try {
      // 1) Code 139 arriving DURING successor launch (after absent-endpoint preflight) emits ONLY died_respawn
      // and consumes code 139 on BOTH launch success and launch failure.
      for (const failLaunch of [false, true]) {
        trackMock.mockClear()
        const subDir = mkdtempSync(join(tmpdir(), `topo-r13-late139-${failLaunch}-`))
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
      const ttlDir = mkdtempSync(join(tmpdir(), 'topo-r13-ttl-'))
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
    const dir = mkdtempSync(join(tmpdir(), 'topo-death-r14-'))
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

  it('recognizes typed cleanup/handover cancellations, rechecks uncertain predecessors and deferred replacements at retry/veto, ranks exact starts independently of LRU, and releases consecutive respawn leases', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'topo-death-r15-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let clockMs = 300_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clockMs)
    try {
      // 1) Typed cleanup and handover cancellations during uninstall validation MUST NOT emit died_respawn on veto.
      for (const cancelError of [
        new DaemonOperationCanceledError('Daemon cleanup canceled'),
        new DaemonEndpointOwnershipError('Daemon handover canceled', { canceled: true })
      ]) {
        trackMock.mockClear()
        const idLive = id(9811, clockMs, `cancel-live-${cancelError.message}`)
        let step = 0
        let releaseFence!: () => void
        const s = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async () => {
            step++
            if (step === 1) {
              return {
                launchNonce: idLive.launchNonce,
                observedIdentity: idLive,
                shutdown: async () => {}
              }
            }
            releaseFence = acquireHostUninstallValidationFence()
            throw cancelError
          }
        })
        await s.ensureRunning()
        const respawn = createCurrentDaemonRespawnHandler(s, () => idLive)
        await expect(respawn('daemon_died')).rejects.toThrow(cancelError.message)
        releaseFence()
        await Promise.resolve()
        await Promise.resolve()
        expect(trackMock).not.toHaveBeenCalled()
      }

      // 2) Code-139 counterpart: unknown A + B acks shutdown + C fails to launch -> A's code 139 arrives
      // BEFORE automatic daemon_died retry -> retry MUST emit died_respawn and consume code 139.
      trackMock.mockClear()
      const idUncA = id(9821, clockMs, 'unc-139-A')
      const idUncB = id(9822, clockMs + 500, 'unc-139-B')
      const idUncC = id(9823, clockMs + 1_000, 'unc-139-C')
      const childUncA = new EventEmitter()
      let uncStep = 0
      const uncSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          uncStep++
          if (uncStep === 1) {
            watchLaunchedDaemonExit(childUncA, idUncA)
            return {
              launchNonce: idUncA.launchNonce,
              observedIdentity: idUncA,
              shutdown: async () => {}
            }
          }
          if (uncStep === 2) {
            onIncumbentReplaced?.(idUncB)
            throw new Error('launch C failed')
          }
          return {
            launchNonce: idUncC.launchNonce,
            observedIdentity: idUncC,
            shutdown: async () => {}
          }
        }
      })
      await uncSpawner.ensureRunning()
      const uncRespawn = createCurrentDaemonRespawnHandler(uncSpawner, () => idUncA)
      await expect(uncRespawn('stale_bundle')).rejects.toThrow('launch C failed')
      childUncA.emit('exit', 139, null)
      warnSpy.mockClear()
      await uncRespawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9821, code 139) — respawning'
      )
      expect(takeLastDaemonExit(clockMs, idUncA)).toBeNull()

      // 3) Deferred inferred replacement during pending quit (both success & ordinary failure):
      // if A's code 139 arrives AFTER settlement but BEFORE quit veto, veto MUST flush died_respawn (0 stale_bundle).
      for (const failOrdinary of [false, true]) {
        trackMock.mockClear()
        const idQ = id(9831, clockMs, `quit-late139-A-${failOrdinary}`)
        const idQNext = id(9832, clockMs + 500, `quit-late139-B-${failOrdinary}`)
        const childQ = new EventEmitter()
        let qStep = 0
        const qSpawner = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
            qStep++
            if (qStep === 1) {
              watchLaunchedDaemonExit(childQ, idQ)
              return {
                launchNonce: idQ.launchNonce,
                observedIdentity: idQ,
                shutdown: async () => {}
              }
            }
            onIncumbentReplaced?.(null)
            if (failOrdinary) {
              throw new Error('spawn EACCES')
            }
            return {
              launchNonce: idQNext.launchNonce,
              observedIdentity: idQNext,
              shutdown: async () => {}
            }
          }
        })
        await qSpawner.ensureRunning()
        const qRespawn = createCurrentDaemonRespawnHandler(qSpawner, () => idQ)
        markHostQuitPending()
        await (failOrdinary
          ? expect(qRespawn('stale_bundle')).rejects.toThrow('spawn EACCES')
          : qRespawn('stale_bundle'))
        expect(trackMock).not.toHaveBeenCalled()
        // Late code 139 arrives AFTER settlement, BEFORE quit veto!
        childQ.emit('exit', 139, null)
        warnSpy.mockClear()
        clearHostQuitPending()
        await Promise.resolve()
        await Promise.resolve()
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 9831, code 139) — respawning'
        )
        expect(takeLastDaemonExit(clockMs, idQ)).toBeNull()
      }

      // 4) Exit-record exact-start preference & exit-time ordering independent of LRU touch reordering.
      clearDaemonExitRecords()
      const startA = clockMs
      const startB = clockMs + 1_000
      const idWithinA = id(9850, startA, 'within5s-A')
      const idWithinB = id(9850, startB, 'within5s-B')
      const cA = new EventEmitter()
      watchLaunchedDaemonExit(cA, idWithinA)
      clockMs = startA + 500
      cA.emit('exit', 139, null)
      const cB = new EventEmitter()
      watchLaunchedDaemonExit(cB, idWithinB)
      clockMs = startB + 500
      cB.emit('exit', 0, null)
      // Non-consuming read of A moves A to the tail of LRU, yet fallback approximate query MUST still pick newer B.
      expect(getDaemonExitClassification(idWithinA, clockMs)).toBe('abnormal')
      expect(getDaemonExitClassification({ pid: 9850, startedAtMs: startA + 500 }, clockMs)).toBe(
        'clean'
      )
      // Exact start match for A MUST select A (139), never newer B within 5s!
      expect(takeLastDaemonExit(clockMs, { pid: 9850, startedAtMs: startA })?.code).toBe(139)
      expect(takeLastDaemonExit(clockMs, { pid: 9850, startedAtMs: startB })?.code).toBe(0)

      // 5) Consecutive replaceIdleDaemon calls (resolver -> stale_bundle) must release the first adoption lease
      // both when getDaemonLiveSessionCount reconnects and if a second doRespawn overwrites the lease.
      const lease1 = vi.fn()
      const lease2 = vi.fn()
      const lease3 = vi.fn()
      let leaseSeq = 0
      const leaseSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          leaseSeq++
          const cur = id(9860 + leaseSeq, clockMs + leaseSeq * 100, `lease-${leaseSeq}`)
          const release = leaseSeq === 2 ? lease1 : leaseSeq === 3 ? lease2 : lease3
          return {
            launchNonce: cur.launchNonce,
            observedIdentity: cur,
            releaseAdoptionLease: leaseSeq === 1 ? undefined : release,
            shutdown: async () => {}
          }
        }
      })
      const leaseInfo = await leaseSpawner.ensureRunning()
      const leaseAdapter = createCurrentDaemonAdapter(
        leaseSpawner,
        leaseInfo,
        dir,
        join(dir, 'history')
      )
      vi.spyOn(leaseAdapter['client'], 'ensureConnected').mockResolvedValue(undefined)
      vi.spyOn(leaseAdapter['client'], 'request').mockResolvedValue({ sessions: [] })
      vi.spyOn(leaseAdapter['client'], 'disconnect').mockImplementation(() => {})
      await leaseAdapter['replaceIdleDaemon']('[test]', '[test] respawn 1', 'unhealthy_resolver')
      expect(lease1).not.toHaveBeenCalled()
      // Second consecutive check reconnects in getDaemonLiveSessionCount and respawns again -> lease1 MUST be released!
      await leaseAdapter['replaceIdleDaemon']('[test]', '[test] respawn 2', 'stale_bundle')
      expect(lease1).toHaveBeenCalledTimes(1)
      expect(lease2).not.toHaveBeenCalled()
      // Direct back-to-back doRespawn without ensureConnected must ALSO release lease2 before storing lease3!
      await leaseAdapter['doRespawn']('[test] respawn 3', 'severed_tcc_attribution')
      expect(lease2).toHaveBeenCalledTimes(1)
      expect(lease3).not.toHaveBeenCalled()
      leaseAdapter.dispose()
      expect(lease3).toHaveBeenCalledTimes(1)

      // 6) Veto reclassification of A's late code 139 marks ONLY A eligible — never flushing throttled/reconnecting B.
      trackMock.mockClear()
      const idVetoA = id(9871, clockMs, 'veto-only-A')
      const idVetoB = id(9872, clockMs + 500, 'veto-only-B')
      const childVetoA = new EventEmitter()
      let vetoStep = 0
      const vetoSpawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 2,
          windowMs: 60_000,
          now: () => clockMs
        }),
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          vetoStep++
          if (vetoStep === 1) {
            watchLaunchedDaemonExit(childVetoA, idVetoA)
            return {
              launchNonce: idVetoA.launchNonce,
              observedIdentity: idVetoA,
              shutdown: async () => {}
            }
          }
          if (vetoStep === 2) {
            onIncumbentReplaced?.(null)
            return {
              launchNonce: idVetoB.launchNonce,
              observedIdentity: idVetoB,
              shutdown: async () => {}
            }
          }
          return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idVetoB)
        }
      })
      await vetoSpawner.ensureRunning()
      const vetoRespawn = createCurrentDaemonRespawnHandler(vetoSpawner, () => idVetoA)
      markHostQuitPending()
      await vetoRespawn('stale_bundle') // attempt 2 -> launches B, queues inferred replacement for A
      await expect(vetoRespawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError) // B throttled!
      childVetoA.emit('exit', 139, null)
      warnSpy.mockClear()
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      // ONLY A emits (1 event); throttled B stays pending and is dropped when B is re-adopted alive!
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9871, code 139) — respawning'
      )
      clockMs += 60_001
      await vetoRespawn('daemon_died')
      expect(trackMock).toHaveBeenCalledTimes(1)

      // 7) Uninstall abort after inferred self-retirement while A's exit is unknown retains A for retry recheck.
      trackMock.mockClear()
      const idCancelA = id(9881, clockMs, 'cancel-inferred-A')
      const idCancelB = id(9882, clockMs + 500, 'cancel-inferred-B')
      const childCancelA = new EventEmitter()
      let cancelStep = 0
      let releaseCancelFence!: () => void
      const cancelSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          cancelStep++
          if (cancelStep === 1) {
            watchLaunchedDaemonExit(childCancelA, idCancelA)
            return {
              launchNonce: idCancelA.launchNonce,
              observedIdentity: idCancelA,
              shutdown: async () => {}
            }
          }
          if (cancelStep === 2) {
            onIncumbentReplaced?.(null)
            releaseCancelFence = acquireHostUninstallValidationFence()
            throw new Error('Daemon startup canceled during uninstall')
          }
          return {
            launchNonce: idCancelB.launchNonce,
            observedIdentity: idCancelB,
            shutdown: async () => {}
          }
        }
      })
      await cancelSpawner.ensureRunning()
      const cancelRespawn = createCurrentDaemonRespawnHandler(cancelSpawner, () => idCancelA)
      await expect(cancelRespawn('stale_bundle')).rejects.toThrow('canceled during uninstall')
      releaseCancelFence()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock).not.toHaveBeenCalled()
      childCancelA.emit('exit', 139, null)
      warnSpy.mockClear()
      await cancelRespawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9881, code 139) — respawning'
      )
      expect(takeLastDaemonExit(clockMs, idCancelA)).toBeNull()

      // 8) Reused bare-PID record must NOT preempt an exact start match stored under a nonce key.
      clearDaemonExitRecords()
      const exactStart = clockMs
      const exactId = id(9890, exactStart, 'exact-nonce-key')
      const cExact = new EventEmitter()
      watchLaunchedDaemonExit(cExact, exactId)
      cExact.emit('exit', 139, null)
      const cBare = new EventEmitter()
      watchLaunchedDaemonExit(cBare, 9890)
      cBare.emit('exit', 0, null)
      expect(takeLastDaemonExit(clockMs, { pid: 9890, startedAtMs: exactStart })?.code).toBe(139)

      // 9) Disposal during a busy requestIdleRetirement response must NOT report admissionReopened: true.
      const busyId = id(9895, clockMs, 'busy-dispose')
      const busySpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => ({
          launchNonce: busyId.launchNonce,
          observedIdentity: busyId,
          shutdown: async () => {}
        })
      })
      const busyInfo = await busySpawner.ensureRunning()
      const busyAdapter = createCurrentDaemonAdapter(
        busySpawner,
        busyInfo,
        dir,
        join(dir, 'history')
      )
      vi.spyOn(busyAdapter['client'], 'ensureConnected').mockResolvedValue(undefined)
      vi.spyOn(busyAdapter['client'], 'getDaemonIdentity').mockReturnValue(busyId)
      vi.spyOn(busyAdapter['client'], 'disconnect').mockImplementation(() => {})
      vi.spyOn(busyAdapter['client'], 'request').mockImplementation(async () => {
        busyAdapter.dispose()
        return { retiring: false }
      })
      const busyResult = await busyAdapter.requestIdleRetirement(busyId.launchNonce)
      expect(busyResult).toEqual({ state: 'busy', liveSessions: null })
      expect(busyAdapter.isIdleRetirementAdmissionClosed()).toBe(true)
    } finally {
      nowSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
