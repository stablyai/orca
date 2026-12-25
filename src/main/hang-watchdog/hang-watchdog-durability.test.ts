import { mkdtempSync, rmSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as hangMarker from './hang-detection-marker'
import { collectHangMachineSnapshot } from './hang-incident-snapshot'
import { hangObservationUnresponsiveMs } from './hang-observation-schema'
import { asHangObservations, latestHangMarker } from './hang-observations'
import { createHangWatchdogDetectionLoop } from './hang-watchdog-detection-loop'
import type { MainToHangWatchdogWorkerMessage } from './hang-watchdog-worker-protocol'
import { runWatchdog } from './main-thread-hang-watchdog-entry'
import { findUnrecoveredStall } from './unrecovered-stall-selection'

const dirs: string[] = []
const stores: ReturnType<typeof hangMarker.createHangObservationStore>[] = []

beforeEach(() => {
  const createStore = hangMarker.createHangObservationStore
  vi.spyOn(hangMarker, 'createHangObservationStore').mockImplementation((...args) => {
    const store = createStore(...args)
    stores.push(store)
    return store
  })
})

afterEach(async () => {
  vi.useRealTimers()
  // Shutdown records the open stall; cleanup must not race that write.
  await Promise.all(stores.splice(0).map((store) => store.waitSettled(5_000)))
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempMarkerPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hang-watchdog-durability-'))
  dirs.push(dir)
  return join(dir, 'main-thread-hang.json')
}

function createFakePort() {
  const listeners: ((message: MainToHangWatchdogWorkerMessage) => void)[] = []
  return {
    port: {
      on: (_event: 'message', listener: (message: MainToHangWatchdogWorkerMessage) => void) => {
        listeners.push(listener)
      },
      close: () => {}
    },
    send: (message: MainToHangWatchdogWorkerMessage) => {
      for (const listener of listeners) {
        listener(message)
      }
    }
  }
}

function createWriteTracker(markerPath: string) {
  let count = 0
  let waiters: (() => void)[] = []
  const notify = (): void => {
    for (const resolve of waiters.splice(0)) {
      resolve()
    }
  }
  return {
    renameFile: async (from: string, to: string): Promise<void> => {
      await rename(from, to)
      count += 1
      notify()
    },
    waitForCount: async (target: number): Promise<void> => {
      while (count < target) {
        await new Promise<void>((resolve) => waiters.push(resolve))
      }
      await Promise.resolve()
      await Promise.resolve()
    },
    get count(): number {
      return count
    },
    readObservations: () =>
      asHangObservations(hangMarker.readAvailableHangDetectionMarker(markerPath))
  }
}

describe('hang watchdog sleep vs starvation across linux, darwin, and win32', () => {
  it('linux: escalates past timeout under CPU/swap starvation (wallGap ≈ monoGap) instead of resetting as sleep', () => {
    let wall = 1_000
    let mono = 1_000
    const stalls: number[] = []
    const hangs: number[] = []
    const sleeps: number[] = []
    const gaps: number[] = []

    const loop = createHangWatchdogDetectionLoop({
      timeoutMs: 45_000,
      checkIntervalMs: 5_000,
      stallMs: 8_000,
      now: () => wall,
      monotonicNow: () => mono,
      onStallDetected: (ms) => {
        stalls.push(ms)
        return true
      },
      onHangDetected: (ms) => {
        hangs.push(ms)
      },
      onHangResolved: () => {},
      onStallEndedBySleep: (ms) => sleeps.push(ms),
      onWatchdogGap: (ms) => gaps.push(ms)
    })

    // First 20 s starvation gap: monotonic clock advanced equally, so this is NOT system sleep.
    wall += 20_000
    mono += 20_000
    loop.tick()
    expect(stalls).toEqual([20_000])
    expect(sleeps).toEqual([])
    expect(gaps).toEqual([])

    // Second 20 s starvation gap: active stall is preserved (not ended as sleep).
    wall += 20_000
    mono += 20_000
    loop.tick()
    expect(sleeps).toEqual([])
    expect(hangs).toEqual([])

    // Third 20 s starvation gap crosses 45 s timeout and escalates to hang.
    wall += 20_000
    mono += 20_000
    loop.tick()
    expect(sleeps).toEqual([])
    expect(gaps).toEqual([])
    expect(hangs).toEqual([60_000])
  })

  it('linux: still treats real OS sleep (wallGap=60s, monoGap=5s) as sleep and avoids false-positive hangs', () => {
    let wall = 1_000
    let mono = 1_000
    const hangs: number[] = []
    const sleeps: number[] = []
    const gaps: number[] = []

    const loop = createHangWatchdogDetectionLoop({
      timeoutMs: 45_000,
      checkIntervalMs: 5_000,
      stallMs: 8_000,
      now: () => wall,
      monotonicNow: () => mono,
      onStallDetected: () => true,
      onHangDetected: (ms) => {
        hangs.push(ms)
      },
      onHangResolved: () => {},
      onStallEndedBySleep: (ms) => sleeps.push(ms),
      onWatchdogGap: (ms) => gaps.push(ms)
    })

    wall += 10_000
    mono += 10_000
    loop.tick()

    // Real system sleep: wall clock jumped 60 s while monotonic clock only moved 5 s.
    wall += 60_000
    mono += 5_000
    loop.tick()

    expect(gaps).toEqual([60_000])
    expect(sleeps).toEqual([60_000])
    expect(hangs).toEqual([])

    wall += 5_000
    mono += 5_000
    loop.tick()
    expect(hangs).toEqual([])
  })

  it('darwin: treats sleep gap as sleep and records a real 60 s main-thread freeze while ticks keep running', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.setSystemTime(4_000_000)
    // Simulate darwin mach_continuous_time(), which keeps counting during system sleep.
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now())

    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    const writes = createWriteTracker(markerPath)
    const captureStarted = Promise.withResolvers<void>()
    let captureCount = 0
    runWatchdog(
      { parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
      port,
      {
        renameFile: writes.renameFile,
        captures: {
          capture: () => {
            captureCount += 1
            captureStarted.resolve()
          },
          shutdown: () => {}
        },
        readCompletedContext: async () => null,
        collectMachineSnapshot: () => new Promise<never>(() => {})
      }
    )

    try {
      // Stall at 10 s, then real Mac sleep (60 s gap WITH suspend receipt): ends stall by sleep, 0 hangs.
      await vi.advanceTimersByTimeAsync(10_000)
      // Separate the initial marker and its context from the suspend receipt so writes cannot coalesce.
      await writes.waitForCount(2)
      send({ type: 'power-event', event: 'suspend', observedAt: Date.now() })
      await writes.waitForCount(3)
      vi.setSystemTime(Date.now() + 60_000)
      await vi.advanceTimersByTimeAsync(5_000)
      await writes.waitForCount(4)
      const afterSleep = writes.readObservations()?.observations ?? []
      expect(captureCount).toBe(0)
      expect(afterSleep[0]?.tier).toBe('stall')
      expect(afterSleep[0]?.watchdogGap?.durationMs).toBe(65_000)
      expect(findUnrecoveredStall(afterSleep)).toBeNull()

      // Wake and resume, then a real 60 s main-thread freeze with watchdog ticks still running every 5 s.
      send({ type: 'power-event', event: 'resume', observedAt: Date.now() })
      send({ type: 'heartbeat' })
      for (let tick = 1; tick <= 12; tick += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        await stores.at(-1)?.waitSettled(5_000)
      }
      await captureStarted.promise
      const afterFreeze = writes.readObservations()?.observations ?? []
      const unrecovered = findUnrecoveredStall(afterFreeze)
      expect(unrecovered?.tier).toBe('hang')
      expect(unrecovered ? hangObservationUnresponsiveMs(unrecovered) : 0).toBe(60_000)
      expect(captureCount).toBe(1)
    } finally {
      send({ type: 'shutdown' })
    }
  })

  it('darwin: does not record a freeze on a second 15-minute sleep gap without a new suspend notice (tick-first and heartbeat-first)', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now())

    const results: Record<
      'tick-first' | 'heartbeat-first',
      { freezes: string[]; latestHang: boolean; watchdogGaps: number; captureCount: number }
    > = {
      'tick-first': { freezes: [], latestHang: false, watchdogGaps: 0, captureCount: 0 },
      'heartbeat-first': { freezes: [], latestHang: false, watchdogGaps: 0, captureCount: 0 }
    }

    for (const order of ['tick-first', 'heartbeat-first'] as const) {
      vi.setSystemTime(4_200_000)
      const markerPath = tempMarkerPath()
      const { port, send } = createFakePort()
      const writes = createWriteTracker(markerPath)
      let captureCount = 0
      runWatchdog(
        { parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
        port,
        {
          renameFile: writes.renameFile,
          captures: {
            capture: () => {
              captureCount += 1
            },
            shutdown: () => {}
          },
          readCompletedContext: async () => null,
          collectMachineSnapshot: () => new Promise<never>(() => {})
        }
      )

      try {
        // Initial sleep notice, first 15-minute sleep, then brief wake with heartbeats and ticks.
        send({ type: 'power-event', event: 'suspend', observedAt: Date.now() })
        vi.setSystemTime(Date.now() + 15 * 60_000 - 5_000)
        await vi.advanceTimersByTimeAsync(5_000)
        send({ type: 'heartbeat' })
        await vi.advanceTimersByTimeAsync(5_000)
        send({ type: 'heartbeat' })
        await vi.advanceTimersByTimeAsync(5_000)

        // Second 15-minute sleep gap with no new suspend notice.
        if (order === 'tick-first') {
          vi.setSystemTime(Date.now() + 15 * 60_000 - 5_000)
          await vi.advanceTimersByTimeAsync(5_000)
          send({ type: 'heartbeat' })
        } else {
          vi.setSystemTime(Date.now() + 15 * 60_000)
          send({ type: 'heartbeat' })
          await vi.advanceTimersByTimeAsync(5_000)
        }
        await vi.advanceTimersByTimeAsync(250)
        await stores.at(-1)?.waitSettled(5_000)

        const stored = writes.readObservations()
        const observations = stored?.observations ?? []
        results[order] = {
          freezes: observations
            .filter((item) => item.kind === 'heartbeat-stall')
            .map((item) => `${item.tier ?? 'unknown'}:${item.durationMs}`),
          latestHang: Boolean(stored && latestHangMarker(stored)),
          watchdogGaps: observations.filter((item) => item.kind === 'watchdog-gap').length,
          captureCount
        }
      } finally {
        send({ type: 'shutdown' })
      }
    }

    expect(results).toEqual({
      'tick-first': { freezes: [], latestHang: false, watchdogGaps: 2, captureCount: 0 },
      'heartbeat-first': { freezes: [], latestHang: false, watchdogGaps: 2, captureCount: 0 }
    })
  })

  it('darwin: onHangDetected suppresses false hang when a suspend receipt arrived during silence', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.setSystemTime(4_500_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    let captureCount = 0
    runWatchdog({ parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000 }, port, {
      captures: {
        capture: () => {
          captureCount += 1
        },
        shutdown: () => {}
      },
      readCompletedContext: async () => null,
      collectMachineSnapshot: () => new Promise<never>(() => {})
    })

    try {
      await vi.advanceTimersByTimeAsync(40_000)
      send({ type: 'power-event', event: 'suspend', observedAt: Date.now() })
      // Short 10 s gap (<= sleepGapMs 15 s) pushes silence to 50 s (> timeoutMs), guarded by suspendedSince.
      vi.setSystemTime(Date.now() + 5_000)
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.advanceTimersByTimeAsync(250)
      expect(captureCount).toBe(0)
      expect(hangMarker.readAvailableHangDetectionMarker(markerPath)).toBeNull()
    } finally {
      send({ type: 'shutdown' })
    }
  })

  it('win32: omitting monotonicNow preserves wall-clock sleep-gap rule', () => {
    let wall = 1_000
    const hangs: number[] = []
    const sleeps: number[] = []

    const loop = createHangWatchdogDetectionLoop({
      timeoutMs: 45_000,
      checkIntervalMs: 5_000,
      stallMs: 8_000,
      now: () => wall,
      onStallDetected: () => true,
      onHangDetected: (ms) => {
        hangs.push(ms)
      },
      onHangResolved: () => {},
      onStallEndedBySleep: (ms) => sleeps.push(ms)
    })

    wall += 10_000
    loop.tick()
    wall += 20_000
    loop.tick()
    expect(sleeps).toEqual([20_000])
    expect(hangs).toEqual([])
  })
})

describe('hang watchdog marker-before-spawn ordering, retry, and duration', () => {
  it('persists main-thread-hang.json before invoking blocking capture or machine snapshot', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    vi.setSystemTime(1_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    const writes = createWriteTracker(markerPath)
    const machineStarted = Promise.withResolvers<void>()
    const captureStarted = Promise.withResolvers<void>()
    let markerAtMachineStart = false
    let markerAtCapture: ReturnType<typeof latestHangMarker> = null
    let unrecoveredAtCapture = false
    const never = new Promise<never>(() => {})

    runWatchdog(
      { parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
      port,
      {
        renameFile: writes.renameFile,
        captures: {
          capture: () => {
            const stored = writes.readObservations()
            markerAtCapture = stored ? latestHangMarker(stored) : null
            unrecoveredAtCapture = Boolean(stored && findUnrecoveredStall(stored.observations))
            captureStarted.resolve()
          },
          shutdown: () => {}
        },
        readCompletedContext: async () => null,
        collectMachineSnapshot: () => {
          markerAtMachineStart = Boolean(writes.readObservations()?.observations.length)
          machineStarted.resolve()
          return never
        }
      }
    )

    try {
      // Stall at 10 s: marker writes before collectMachineSnapshot starts (which then blocks forever).
      await vi.advanceTimersByTimeAsync(10_000)
      await writes.waitForCount(1)
      await machineStarted.promise
      expect(markerAtMachineStart).toBe(true)

      // Advance to hang escalation at 50 s; marker with tier:'hang' persists before capture starts.
      for (let step = 0; step < 8; step += 1) {
        const before = writes.count
        await vi.advanceTimersByTimeAsync(5_000)
        await writes.waitForCount(before + 1)
      }
      await captureStarted.promise

      expect(markerAtCapture).toMatchObject({ parentPid: 4242, selfRecovered: false })
      expect(unrecoveredAtCapture).toBe(true)
    } finally {
      send({ type: 'shutdown' })
    }
  })

  it('starts capture after 250 ms when marker disk write stalls, unless main recovered in the meantime', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    vi.setSystemTime(2_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    let captureCount = 0
    const releaseRename = Promise.withResolvers<void>()

    runWatchdog({ parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000 }, port, {
      renameFile: async (from, to) => {
        await releaseRename.promise
        await rename(from, to)
      },
      captures: {
        capture: () => {
          captureCount += 1
        },
        shutdown: () => {}
      },
      readCompletedContext: async () => null,
      collectMachineSnapshot: () => new Promise<never>(() => {})
    })

    try {
      await vi.advanceTimersByTimeAsync(50_000)
      expect(captureCount).toBe(0)

      // Still waiting at 249 ms; proceeds at 250 ms even though rename never finished.
      await vi.advanceTimersByTimeAsync(249)
      expect(captureCount).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(captureCount).toBe(1)

      // Recover at t=50_250, then advance to the next hang tick (t=100_000, 49_750 ms later) without crossing 250 ms.
      send({ type: 'heartbeat' })
      await vi.advanceTimersByTimeAsync(49_750)
      expect(captureCount).toBe(1)
      // Main recovers during the 250 ms wait -> stale capture must not start.
      send({ type: 'heartbeat' })
      await vi.advanceTimersByTimeAsync(250)
      expect(captureCount).toBe(1)
    } finally {
      releaseRename.resolve()
      send({ type: 'shutdown' })
    }
  })

  it('retries failed async marker writes on the next tick and advances watchdogTickAt past escalation', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    vi.setSystemTime(3_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    const failedSlowWrite = Promise.withResolvers<void>()
    let failOnWrite = false
    const writes = createWriteTracker(markerPath)

    runWatchdog({ parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000 }, port, {
      renameFile: async (from, to) => {
        if (failOnWrite) {
          failOnWrite = false
          failedSlowWrite.resolve()
          throw new Error('simulated transient EIO')
        }
        await writes.renameFile(from, to)
      },
      captures: { capture: () => {}, shutdown: () => {} },
      readCompletedContext: async () => null,
      collectMachineSnapshot: () => new Promise<never>(() => {})
    })

    try {
      // Escalate at 50 s (write #1 + enrichment completedSpans write #2), then finish the 60 s fast window (writes #3..#13 at 55 s..105 s).
      await vi.advanceTimersByTimeAsync(50_000)
      await writes.waitForCount(2)
      for (let tick = 1; tick <= 12; tick += 1) {
        const expected = tick <= 11 ? 2 + tick : 13
        await vi.advanceTimersByTimeAsync(5_000)
        await writes.waitForCount(expected)
      }
      // Advance 20 s into the 30 s cadence (115 s..130 s, no writes yet).
      await vi.advanceTimersByTimeAsync(20_000)

      // Fail the scheduled 30 s hang-tick write at 135 s -> leaves writer unsettled.
      failOnWrite = true
      await vi.advanceTimersByTimeAsync(5_000)
      await failedSlowWrite.promise
      await Promise.resolve()
      expect(writes.readObservations()?.observations[0]?.watchdogTickAt).toBe(3_105_000)

      // Next tick at 140 s is outside the 30 s write cadence; ONLY retryIfUnsettled persists 3_135_000.
      await vi.advanceTimersByTimeAsync(5_000)
      await writes.waitForCount(14)
      expect(writes.readObservations()?.observations[0]?.watchdogTickAt).toBe(3_135_000)

      // Advance to 285 s (5 more 30 s cadence writes: 165 s, 195 s, 225 s, 255 s, 285 s).
      let expectedWrites = 14
      for (let tick = 1; tick <= 29; tick += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        if (tick >= 5 && (tick - 5) % 6 === 0) {
          expectedWrites += 1
          await writes.waitForCount(expectedWrites)
        }
      }
      const persisted = writes.readObservations()
      const record = persisted?.observations[0]
      expect(record?.selfRecovered).toBe(false)
      expect(record?.watchdogTickAt).toBe(3_285_000)
      expect(record ? hangObservationUnresponsiveMs(record) : 0).toBe(285_000)
    } finally {
      send({ type: 'shutdown' })
    }
  })

  it.each(['idle', 'in flight'])(
    'saves a recovery at once during write backoff (failing write %s) while tick stamps keep backing off',
    async (failingWrite) => {
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'Date',
          'performance'
        ]
      })
      const start = 6_000_000
      vi.setSystemTime(start)
      const markerPath = tempMarkerPath()
      const { port, send } = createFakePort()
      const attempts: number[] = []
      let diskFails = false
      let heldFailure: PromiseWithResolvers<void> | null = null
      runWatchdog(
        { parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
        port,
        {
          renameFile: async (from, to) => {
            attempts.push((Date.now() - start) / 1_000)
            if (diskFails) {
              await heldFailure?.promise
              throw new Error('simulated EIO')
            }
            await rename(from, to)
          },
          captures: { capture: () => {}, shutdown: () => {} },
          readCompletedContext: async () => null,
          collectMachineSnapshot: () => new Promise<never>(() => {})
        }
      )
      const store = stores.at(-1)
      // vi.waitFor would advance the fake clock; setImmediate is real here.
      const attemptCount = async (target: number): Promise<void> => {
        while (attempts.length < target) {
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      const stored = () =>
        asHangObservations(hangMarker.readAvailableHangDetectionMarker(markerPath))?.observations ??
        []

      try {
        await vi.advanceTimersByTimeAsync(10_000)
        await attemptCount(2)
        await store?.waitSettled(5_000)
        expect(findUnrecoveredStall(stored())).not.toBeNull()

        diskFails = true
        attempts.length = 0
        for (let tick = 0; tick < 4; tick += 1) {
          await vi.advanceTimersByTimeAsync(5_000)
          await store?.waitSettled(5_000)
        }
        expect(attempts).toEqual([15, 20])

        if (failingWrite === 'in flight') {
          heldFailure = Promise.withResolvers<void>()
          await vi.advanceTimersByTimeAsync(5_000)
          await attemptCount(3)
          send({ type: 'heartbeat' })
          diskFails = false
          heldFailure.resolve()
        } else {
          diskFails = false
          send({ type: 'heartbeat' })
        }
        await store?.waitSettled(5_000)

        expect(stored()[0]?.selfRecovered).toBe(true)
        expect(findUnrecoveredStall(stored())).toBeNull()
      } finally {
        heldFailure?.resolve()
        send({ type: 'shutdown' })
      }
    }
  )

  it('captures in-process loadavg/memory and skips macOS sysctl/vm_stat spawns when aborted', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const controller = new AbortController()
    controller.abort()
    const runProcess = vi.fn<NonNullable<Parameters<typeof collectHangMachineSnapshot>[1]>>()

    const snapshot = await collectHangMachineSnapshot(controller.signal, runProcess)

    expect(runProcess).not.toHaveBeenCalled()
    expect(snapshot.systemMemoryTotalMB).toBeGreaterThan(0)
    expect(snapshot.systemMemoryFreeMB).toBeGreaterThanOrEqual(0)
    expect(snapshot.load1).not.toBeNull()
    expect(snapshot.completedAt).not.toBeNull()
  })
})
