import { EventEmitter } from 'node:events'
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import * as incarnationEvidence from '../../endpoint/identity/daemon-incarnation-evidence'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import * as processIdentityQuery from '../../endpoint/identity/daemon-process-identity-query'
import {
  ensureDaemonSocketDir,
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import { killStaleDaemon } from '../../launch/daemon-stale-kill'
import * as daemonLifecycleEvent from '../../observability/daemon-lifecycle-event'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import {
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive
} from './daemon-current-adapter'
import { LocalPtyProviderChangedError, runCoalescedDaemonRestart } from './daemon-restart-state'
import { teardownRestartTargetIfStillOwned } from './daemon-restart-teardown'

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

it('tracks freshest raw hello through disconnect for restart teardown and propagates ESRCH absence in preflight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-raw-hello-m1-'))
  const socketPath = getDaemonSocketPath(dir)
  ensureDaemonSocketDir(socketPath)
  const makeServer = (launchNonce: string) =>
    new DaemonServer({
      socketPath,
      tokenPath: getDaemonTokenPath(dir),
      launchNonce,
      spawnSubprocess: () => {
        throw new Error('Unexpected session')
      },
      ptySpawnHealthCheck: async () => {}
    })
  const srvX = makeServer('raw-X')
  const srvA = makeServer('raw-A')
  const srvB = makeServer('raw-B')
  class RawHelloProbeAdapter extends DaemonPtyAdapter {
    async rawHelloOnly(): Promise<void> {
      await this.client.ensureConnected()
    }
    disconnectRaw(): void {
      this.client.disconnect()
    }
    seedActive(ids: string[]): void {
      for (const id of ids) {
        this.activeSessionIds.add(id)
      }
    }
  }
  const adapter = new RawHelloProbeAdapter({
    socketPath,
    tokenPath: getDaemonTokenPath(dir)
  })
  const idleAdapter = new RawHelloProbeAdapter({
    socketPath,
    tokenPath: getDaemonTokenPath(dir)
  })
  try {
    // 1) Cached X -> raw hello to A (cache stays X) -> teardown for A MUST clear A's panes & relays,
    //    and acknowledged shutdownIfIdle followed by immediate disconnect MUST still report retiring (M4).
    await srvX.start()
    await adapter.establishLifecycleLease()
    await idleAdapter.establishLifecycleLease()
    const idX = adapter.getLastAuthenticatedDaemonIdentity()!
    adapter.disconnectRaw()
    idleAdapter.disconnectRaw()
    await srvX.shutdown()
    await srvA.start()
    await adapter.rawHelloOnly()
    const idA = adapter.getDaemonIdentity()!
    expect(adapter.getLastAuthenticatedDaemonIdentity()).toEqual(idX)
    expect(adapter.getLatestObservedDaemonIdentity()).toEqual(idA)
    adapter.seedActive(['pane-a1', 'pane-a2'])
    let relayEnded = 0
    teardownRestartTargetIfStillOwned({
      expectedOwner: idA,
      currentOnly: adapter,
      currentAdapter: adapter,
      primaryRelayHost: null,
      endRelays: () => {
        relayEnded++
      }
    })
    expect(adapter.getActiveSessionIds()).toEqual([])
    expect(relayEnded).toBe(1)

    adapter.disconnectRaw()
    await idleAdapter.rawHelloOnly()
    expect(idleAdapter.getLastAuthenticatedDaemonIdentity()).toEqual(idX)
    const idleResult = await idleAdapter.requestIdleRetirement(idA.launchNonce)
    expect(idleResult.state).toBe('retiring')
    idleAdapter.disconnectRaw()
    expect(idleAdapter.hasRetiredForIdle()).toBe(true)

    // 2) Cached A -> raw hello to B then disconnect (connected=null, cache=A) -> delayed teardown for A MUST preserve B.
    const srvA2 = makeServer('raw-A')
    try {
      await srvA.shutdown().catch(() => {})
      await srvA2.start()
      await adapter.establishLifecycleLease()
      const idA2 = adapter.getLastAuthenticatedDaemonIdentity()!
      adapter.disconnectRaw()
      await srvA2.shutdown()
      await srvB.start()
      await adapter.rawHelloOnly()
      const idB = adapter.getDaemonIdentity()!
      adapter.disconnectRaw()
      await srvB.shutdown()
      expect(adapter.getDaemonIdentity()).toBeNull()
      expect(adapter.getLastAuthenticatedDaemonIdentity()).toEqual(idA2)
      expect(adapter.getLatestObservedDaemonIdentity()).toEqual(idB)
      adapter.seedActive(['pane-b1'])
      relayEnded = 0
      teardownRestartTargetIfStillOwned({
        expectedOwner: idA2,
        currentOnly: adapter,
        currentAdapter: adapter,
        primaryRelayHost: null,
        endRelays: () => {
          relayEnded++
        }
      })
      expect(adapter.getActiveSessionIds()).toEqual(['pane-b1'])
      expect(relayEnded).toBe(0)
    } finally {
      await srvA2.shutdown().catch(() => {})
    }

    // 3) Real preflight ESRCH on missing-socket restart propagates confirmedAbsentOnly without kill attribution.
    const esrchOwner = { pid: 9_199, startedAtMs: 1, launchNonce: 'preflight-esrch' }
    publishDaemonPidFile(getDaemonPidPath(dir), esrchOwner)
    const inspectSpy = vi
      .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
      .mockResolvedValue('match')
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGTERM') {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const calls: { id: unknown; confirmedAbsentOnly?: boolean }[] = []
    try {
      await prepareDaemonReplacement({
        runtimeDir: dir,
        socketPath,
        tokenPath: getDaemonTokenPath(dir),
        entryPath: '/entry',
        recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
        attributedReason: null,
        initialOwner: esrchOwner,
        restartOwner: esrchOwner,
        adoptionIdentity: null,
        releaseAdoptionClient: () => {},
        takeAdoptionClient: () => null,
        preserveDaemon: async () => {
          throw new Error('unexpected preserve')
        },
        launchNonce: 'next-nonce',
        onIncumbentReplaced: (id, details) => {
          calls.push({ id, confirmedAbsentOnly: details?.confirmedAbsentOnly })
        }
      })
      expect(calls).toEqual([{ id: esrchOwner, confirmedAbsentOnly: true }])
    } finally {
      inspectSpy.mockRestore()
      killSpy.mockRestore()
    }
  } finally {
    adapter.dispose()
    idleAdapter.dispose()
    await srvX.shutdown().catch(() => {})
    await srvA.shutdown().catch(() => {})
    await srvB.shutdown().catch(() => {})
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})

// A signal-live or EPERM PID alone proves nothing; argv and start time identify the live daemon.
const proveSignalLivePidIsDaemon = () =>
  vi.spyOn(incarnationEvidence, 'probeDaemonProcessIdentity').mockResolvedValue({
    state: 'present',
    reason: 'macos_identity_match',
    evidenceSources: ['process_command_line']
  })

it('distinguishes unverified/skewed start time from exit, handles missing/torn expected records, and preserves PID claims on unknown/logging errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-stale-r34-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = getDaemonTokenPath(dir)
  const pidPath = getDaemonPidPath(dir)
  try {
    // M1 + M3 + L1: PID 2_147_483_647 exceeds Linux pid_max so /proc/<pid>/cmdline never collides;
    // both unavailable and skewed (3500ms) OS start time with matching live argv/nonce return 'unknown'
    // and never trigger onOwnerConfirmedAbsent.
    const liveOwner = { pid: 2_147_483_647, startedAtMs: 10_000, launchNonce: 'r34-unverified' }
    publishDaemonPidFile(pidPath, liveOwner)
    const liveCmdLine = `orca-terminal-host --socket ${socketPath} --token ${tokenPath} --launch-nonce ${liveOwner.launchNonce}`
    const killLiveSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      for (const actualStart of [null, liveOwner.startedAtMs - 3_500] as const) {
        const psSpy = vi
          .spyOn(processIdentityQuery, 'getPsProcessIdentityAsync')
          .mockResolvedValue({
            commandLine: liveCmdLine,
            startedAtMs: actualStart
          })
        try {
          if (process.platform !== 'win32') {
            expect(
              await pidIdentity.inspectDaemonProcessIdentity(
                liveOwner.pid,
                socketPath,
                tokenPath,
                liveOwner,
                undefined,
                undefined,
                liveOwner.launchNonce
              )
            ).toBe('unknown')
          }
        } finally {
          psSpy.mockRestore()
        }
      }
      let absentCalls = 0
      const inspectUnknown = vi
        .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
        .mockResolvedValue('unknown')
      try {
        expect(
          await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
            expectedOwner: liveOwner,
            requiredLaunchNonce: liveOwner.launchNonce,
            probeEndpoint: async () => 'refused',
            onOwnerConfirmedAbsent: () => {
              absentCalls++
            }
          })
        ).toEqual({ killed: false, liveOwnerSurvived: true })
        expect(absentCalls).toBe(0)
        expect(existsSync(pidPath)).toBe(true)

        // M3 (initial unknown + unverifiable socket + throwing console.warn): MUST preserve PID claim.
        const warnThrow = vi.spyOn(console, 'warn').mockImplementation(() => {
          throw new Error('broken stderr')
        })
        try {
          expect(
            await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
              expectedOwner: liveOwner,
              probeEndpoint: async () => 'unknown',
              onOwnerConfirmedAbsent: () => {
                absentCalls++
              }
            })
          ).toEqual({ killed: false, liveOwnerSurvived: true })
          expect(absentCalls).toBe(0)
          expect(existsSync(pidPath)).toBe(true)
        } finally {
          warnThrow.mockRestore()
        }
        // An owner that cannot be identified stops blocking once nothing can serve the endpoint.
        expect(
          await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
            expectedOwner: liveOwner,
            probeEndpoint: async () => 'refused'
          })
        ).toEqual({ killed: false, liveOwnerSurvived: false })
      } finally {
        inspectUnknown.mockRestore()
      }

      // Round 34 M2: captured live expectedOwner with missing or empty/torn pidPath on missing socket
      // MUST preserve liveOwnerSurvived=true and keep the empty record intact.
      await rm(pidPath, { force: true })
      const inspectLive = proveSignalLivePidIsDaemon()
      expect(
        await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
          expectedOwner: liveOwner,
          probeEndpoint: async () => 'refused',
          onOwnerConfirmedAbsent: () => {
            absentCalls++
          }
        })
      ).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(absentCalls).toBe(0)

      await writeFile(pidPath, '')
      expect(
        await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
          expectedOwner: liveOwner,
          probeEndpoint: async () => 'refused',
          onOwnerConfirmedAbsent: () => {
            absentCalls++
          }
        })
      ).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(absentCalls).toBe(0)
      expect(existsSync(pidPath)).toBe(true)
      inspectLive.mockRestore()
    } finally {
      killLiveSpy.mockRestore()
    }

    // Round 34 M1 + Round 33 M2 + L2:
    // - ENOENT and torn/empty pidPath with requiredLaunchNonce + ESRCH still notify onOwnerConfirmedAbsent.
    // - Final pre-signal recheck ESRCH notifies onOwnerConfirmedAbsent while preserving ownership guard.
    // - Preflight independent liveness check fires confirmedAbsentOnly even when initial inspection was 'unknown'
    //   (ownerAbsent=false, liveOwnerSurvived=true) and ESRCH happens right after killStaleDaemon.
    const deadA = { pid: 9_202, startedAtMs: 1_000, launchNonce: 'r34-dead-A' }
    const killEsrch = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    try {
      for (const mode of ['enoent-connected', 'enoent-dead', 'torn'] as const) {
        await rm(pidPath, { force: true })
        if (mode === 'torn') {
          await writeFile(pidPath, '')
        }
        let absent = 0
        expect(
          await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
            expectedOwner: deadA,
            requiredLaunchNonce: deadA.launchNonce,
            probeEndpoint:
              mode === 'enoent-connected'
                ? async () => 'connected'
                : mode === 'enoent-dead'
                  ? async () => 'missing'
                  : undefined,
            onOwnerConfirmedAbsent: () => {
              absent++
            }
          })
        ).toEqual({ killed: false, liveOwnerSurvived: mode !== 'enoent-dead' })
        expect(absent).toBe(1)
      }

      await rm(pidPath, { force: true })
      publishDaemonPidFile(pidPath, deadA)
      let inspectStep = 0
      const inspectM2 = vi
        .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
        .mockImplementation(async () => (++inspectStep === 1 ? 'match' : 'mismatch'))
      let m2Absent = 0
      try {
        expect(
          await killStaleDaemon(dir, socketPath, tokenPath, undefined, {
            expectedOwner: deadA,
            requiredLaunchNonce: deadA.launchNonce,
            onOwnerConfirmedAbsent: () => {
              m2Absent++
            }
          })
        ).toEqual({ killed: false, liveOwnerSurvived: true })
        expect(m2Absent).toBe(1)
      } finally {
        inspectM2.mockRestore()
      }

      // L2: unknown initial inspection (no onOwnerConfirmedAbsent callback fired) -> ESRCH only at
      // recoverUnresponsivePreflightIncumbent's independent liveness check.
      await rm(pidPath, { force: true })
      publishDaemonPidFile(pidPath, deadA)
      const inspectUnknownL2 = vi
        .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
        .mockResolvedValue('unknown')
      const warnSilence = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const preflightCalls: { id: unknown; confirmedAbsentOnly?: boolean }[] = []
      try {
        await expect(
          prepareDaemonReplacement({
            runtimeDir: dir,
            socketPath,
            tokenPath,
            entryPath: '/entry',
            recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
            attributedReason: null,
            initialOwner: deadA,
            restartOwner: deadA,
            adoptionIdentity: null,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => {
              throw new Error('reprobe failed')
            },
            launchNonce: 'next-nonce',
            onIncumbentReplaced: (id, details) => {
              preflightCalls.push({ id, confirmedAbsentOnly: details?.confirmedAbsentOnly })
            }
          })
        ).rejects.toThrow('could not be confirmed stopped')
        expect(preflightCalls).toEqual([{ id: deadA, confirmedAbsentOnly: true }])
      } finally {
        warnSilence.mockRestore()
        inspectUnknownL2.mockRestore()
      }
    } finally {
      killEsrch.mockRestore()
    }

    // M3 (post-SIGTERM unknown + missing socket + throwing console.warn): MUST preserve PID claim.
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const m3Owner = { pid: 9_203, startedAtMs: 1_000, launchNonce: 'r34-m3-warn' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, m3Owner)
    let m3Inspect = 0
    const inspectM3 = vi
      .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
      .mockImplementation(async () => (++m3Inspect <= 2 ? 'match' : 'unknown'))
    const sigtermSent = Promise.withResolvers<void>()
    const killM3 = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGTERM') {
        sigtermSent.resolve()
      }
      return true
    })
    const warnM3 = vi.spyOn(console, 'warn').mockImplementation(() => {
      throw new Error('broken stderr')
    })
    let m3Absent = 0
    try {
      const pending = killStaleDaemon(dir, socketPath, tokenPath, undefined, {
        expectedOwner: m3Owner,
        probeEndpoint: async () => 'refused',
        onOwnerConfirmedAbsent: () => {
          m3Absent++
        }
      })
      await sigtermSent.promise
      await vi.advanceTimersByTimeAsync(4_000)
      expect(await pending).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(m3Absent).toBe(0)
      expect(existsSync(pidPath)).toBe(true)
    } finally {
      warnM3.mockRestore()
      killM3.mockRestore()
      inspectM3.mockRestore()
      vi.useRealTimers()
    }

    // Round 35 H1 + M1 + M2:
    // H1: manual missing-socket preflight requires approved nonce (never signals recycled PID running --launch-nonce B).
    const ownerH1 = { pid: 2_147_483_647, startedAtMs: 10_000, launchNonce: 'h1-nonce-A' }
    await rm(pidPath, { force: true })
    publishDaemonPidFile(pidPath, ownerH1)
    const psH1 = vi.spyOn(processIdentityQuery, 'getPsProcessIdentityAsync').mockResolvedValue({
      commandLine: `orca-terminal-host --socket ${socketPath} --token ${tokenPath} --launch-nonce h1-nonce-B`,
      startedAtMs: ownerH1.startedAtMs
    })
    const signalsH1: (string | number | undefined)[] = []
    const killH1 = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      signalsH1.push(signal)
      return true
    })
    const h1Calls: { id: unknown; confirmedAbsentOnly?: boolean }[] = []
    try {
      if (process.platform !== 'win32') {
        await expect(
          prepareDaemonReplacement({
            runtimeDir: dir,
            socketPath,
            tokenPath,
            entryPath: '/entry',
            recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
            attributedReason: null,
            initialOwner: ownerH1,
            restartOwner: ownerH1,
            adoptionIdentity: null,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => {
              throw new Error('reprobe failed')
            },
            launchNonce: 'next-nonce',
            onIncumbentReplaced: (id, details) => {
              h1Calls.push({ id, confirmedAbsentOnly: details?.confirmedAbsentOnly })
            }
          })
        ).rejects.toThrow('could not be confirmed stopped')
        expect(signalsH1.filter((s) => s !== 0)).toEqual([])
        expect(h1Calls).toEqual([{ id: ownerH1, confirmedAbsentOnly: true }])
      }
    } finally {
      psH1.mockRestore()
      killH1.mockRestore()
    }

    // M1: vanished/torn pidPath with null initialOwner still guards known live/EPERM owner without signaling or retiring.
    const guardA = { pid: 9_210, startedAtMs: 1_000, launchNonce: 'm1-guard-A' }
    const killEperm = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    const inspectGuardA = proveSignalLivePidIsDaemon()
    try {
      for (const variant of ['restart-enoent', 'stale-torn'] as const) {
        await rm(pidPath, { force: true })
        if (variant === 'stale-torn') {
          await writeFile(pidPath, '')
        }
        const m1Calls: unknown[] = []
        await expect(
          prepareDaemonReplacement({
            runtimeDir: dir,
            socketPath,
            tokenPath,
            entryPath: '/entry',
            recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
            attributedReason: variant === 'stale-torn' ? 'stale_bundle' : null,
            initialOwner: null,
            knownOwner: variant === 'stale-torn' ? guardA : null,
            restartOwner: variant === 'restart-enoent' ? guardA : undefined,
            adoptionIdentity: null,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => {
              throw new Error('reprobe failed')
            },
            launchNonce: 'next-nonce',
            onIncumbentReplaced: (id, details) => {
              m1Calls.push({ id, details })
            }
          })
        ).rejects.toThrow('could not be confirmed stopped')
        expect(m1Calls).toEqual([])
        if (variant === 'stale-torn') {
          expect(existsSync(pidPath)).toBe(true)
        }
      }
    } finally {
      killEperm.mockRestore()
      inspectGuardA.mockRestore()
    }

    // M2: adopted process passes initial signal 0 then exits (ESRCH) during async ps lookup -> 'mismatch' (not 'unknown').
    let m2KillCalls = 0
    const killRaceM2 = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (++m2KillCalls === 1) {
        return true
      }
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    })
    const psRaceM2 = vi
      .spyOn(processIdentityQuery, 'getPsProcessIdentityAsync')
      .mockResolvedValue(null)
    try {
      if (process.platform !== 'win32') {
        expect(
          await pidIdentity.inspectDaemonProcessIdentity(
            2_147_483_647,
            socketPath,
            tokenPath,
            { startedAtMs: 1_000 },
            undefined,
            undefined,
            'm2-nonce'
          )
        ).toBe('mismatch')
      }
    } finally {
      killRaceM2.mockRestore()
      psRaceM2.mockRestore()
    }
  } finally {
    cleanupRelocatedSocketDir(dir)
    await rm(dir, { recursive: true, force: true })
  }
})

it('preserves eligible uncertain predecessor across restart or throttle and flushes only on abnormal exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-uncertain-restart-'))
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const trackSpy = vi.spyOn(daemonLifecycleEvent, 'trackDaemonRetired').mockImplementation(() => {})
  try {
    for (const timing of ['before', 'after', 'alive'] as const) {
      const idA = { pid: 401, startedAtMs: 1_000, launchNonce: `r24-A-${timing}` }
      const idB = { pid: 402, startedAtMs: 2_000, launchNonce: `r24-B-${timing}` }
      const childB = new EventEmitter()
      watchLaunchedDaemonExit(childB, idB)
      let step = 0
      let spawner!: DaemonSpawner
      spawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _o, _c, _r, onIncumbentReplaced) => {
          step++
          if (step === 1) {
            return {
              launchNonce: idA.launchNonce,
              observedIdentity: idA,
              shutdown: async () => {}
            }
          }
          onIncumbentReplaced?.(idA)
          noteDaemonIncarnationObservedLive(spawner, idB)
          throw new Error('adoption lease failed for B')
        }
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idB)
      await expect(respawn('stale_bundle')).rejects.toThrow('adoption lease failed for B')
      warnSpy.mockClear()
      trackSpy.mockClear()

      const gate = Promise.withResolvers<void>()
      const relayRestart = runCoalescedDaemonRestart({ relayOnly: true }, async () => {
        await gate.promise
        return { status: 'confirmation-required', killedCount: 0, adopted: idB }
      })
      if (timing === 'before') {
        childB.emit('exit', 139, null)
      }
      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
      if (timing === 'after') {
        childB.emit('exit', 139, null)
      }
      expect(trackSpy).not.toHaveBeenCalled()
      warnSpy.mockClear()
      gate.resolve()
      await relayRestart
      await new Promise<void>((resolve) => setImmediate(resolve))

      if (timing === 'alive') {
        expect(trackSpy).not.toHaveBeenCalled()
        expect(warnSpy).not.toHaveBeenCalled()
      } else {
        expect(trackSpy.mock.calls).toEqual([['died_respawn']])
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 402, code 139) — respawning'
        )
        expect(takeLastDaemonExit(undefined, idB)).toBeNull()
      }
    }

    // Throttled retry followed by code-139 exit before quit veto must flush B and consume exit 139.
    const idTA = { pid: 501, startedAtMs: 1_000, launchNonce: 'r24-throttle-A' }
    const idTB = { pid: 502, startedAtMs: 2_000, launchNonce: 'r24-throttle-B' }
    const childTB = new EventEmitter()
    watchLaunchedDaemonExit(childTB, idTB)
    let tStep = 0
    let tSpawner!: DaemonSpawner
    tSpawner = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _o, _c, _r, onIncumbentReplaced) => {
        tStep++
        if (tStep === 1) {
          return {
            launchNonce: idTA.launchNonce,
            observedIdentity: idTA,
            shutdown: async () => {}
          }
        }
        if (tStep === 2) {
          onIncumbentReplaced?.(idTA)
          noteDaemonIncarnationObservedLive(tSpawner, idTB)
          throw new Error('adoption lease failed for TB')
        }
        throw new DaemonCrashLoopError({
          allowed: false,
          reason: 'crash_loop',
          attemptsInWindow: 5,
          retryAfterMs: 60_000
        })
      }
    })
    await tSpawner.ensureRunning()
    const tRespawn = createCurrentDaemonRespawnHandler(tSpawner, () => idTB)
    await expect(tRespawn('stale_bundle')).rejects.toThrow('adoption lease failed for TB')
    warnSpy.mockClear()
    trackSpy.mockClear()

    markHostQuitPending()
    await expect(tRespawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    childTB.emit('exit', 139, null)
    expect(trackSpy).not.toHaveBeenCalled()
    warnSpy.mockClear()
    clearHostQuitPending()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(trackSpy.mock.calls).toEqual([['died_respawn']])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 502, code 139) — respawning'
    )
    expect(takeLastDaemonExit(undefined, idTB)).toBeNull()
  } finally {
    trackSpy.mockRestore()
    warnSpy.mockRestore()
    clearDaemonExitRecords()
    await rm(dir, { recursive: true, force: true })
  }
})
