import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as hangMarker from './hang-detection-marker'
import { finalHangMarkerPath, mergeFinalHangMarker } from './hang-final-marker'
import { asHangObservations, latestHangMarker } from './hang-observations'
import { createHangWatchdogDetectionLoop } from './hang-watchdog-detection-loop'
import type { MainToHangWatchdogWorkerMessage } from './hang-watchdog-worker-protocol'
import { runWatchdog } from './main-thread-hang-watchdog-entry'
import { findUnrecoveredStall } from './unrecovered-stall-selection'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './hang-incident-snapshot'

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
      mergeFinalHangMarker(
        asHangObservations(hangMarker.readAvailableHangDetectionMarker(markerPath)),
        hangMarker.readAvailableHangDetectionMarker(finalHangMarkerPath(markerPath))
      )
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

  it('darwin: counts only late checks in a row that main never answered, never a single sleep', () => {
    type Step = ['tick' | 'answer' | 'power', number]
    const ticks = (...at: number[]): Step[] => at.map((second) => ['tick', second])
    const gapsOf = (steps: Step[]): [number, number][] => {
      let wall = 0
      const gaps: [number, number][] = []
      const loop = createHangWatchdogDetectionLoop({
        timeoutMs: 45_000,
        checkIntervalMs: 5_000,
        stallMs: 8_000,
        now: () => wall,
        onStallDetected: () => true,
        onHangDetected: () => {},
        onHangResolved: () => {},
        onWatchdogGap: (ms, startedAt) => gaps.push([ms / 1_000, startedAt / 1_000]),
        onUnansweredLateChecks: (ms, startedAt) => gaps.push([ms / 1_000, startedAt / 1_000])
      })
      for (const [step, second] of steps) {
        wall = second * 1_000
        if (step === 'tick') {
          loop.tick()
        } else if (step === 'answer') {
          loop.recordHeartbeat()
        } else {
          loop.restartLateChecks()
        }
      }
      return gaps
    }

    expect(gapsOf([['answer', 4], ...ticks(5, 49.5)])).toEqual([])
    expect(gapsOf(ticks(20, 40, 60, 80, 100, 120, 140, 160))).toEqual([[60, 20]])
    expect(gapsOf([...ticks(20, 40), ['power', 41], ...ticks(60, 80, 100)])).toEqual([])
    expect(gapsOf([['answer', 60], ...ticks(60.001, 80, 100, 120, 140)])).toEqual([
      [60.001, 0],
      [60, 80]
    ])
    expect(gapsOf(ticks(20, 40, 60, 110, 130))).toEqual([[50, 60]])
  })

  it('darwin: keeps a silence across late checks apart from an already recovered stall, and a known sleep out of it', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    const recordsWhen = async (
      situation: 'starved' | 'sleeping' | 'clock set back'
    ): Promise<string[]> => {
      vi.setSystemTime(4_200_000)
      const markerPath = tempMarkerPath()
      const { port, send } = createFakePort()
      const writes = createWriteTracker(markerPath)
      runWatchdog(
        { parentPid: 4242, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
        port,
        {
          renameFile: writes.renameFile,
          captures: { capture: () => {}, shutdown: () => {} },
          readCompletedContext: async () => null,
          collectMachineSnapshot: () => new Promise<never>(() => {})
        }
      )
      await vi.advanceTimersByTimeAsync(12_000)
      send({ type: 'heartbeat' })
      await vi.advanceTimersByTimeAsync(3_000)
      if (situation === 'clock set back') {
        vi.setSystemTime(4_100_000)
        send({ type: 'heartbeat' })
        await vi.advanceTimersByTimeAsync(5_000)
      }
      for (let check = 0; check < 5; check += 1) {
        if (situation === 'sleeping') {
          send({ type: 'power-event', event: 'suspend', observedAt: Date.now() })
        }
        vi.setSystemTime(Date.now() + 15_000)
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await stores.at(-1)?.waitSettled(5_000)
      const observations = writes.readObservations()?.observations ?? []
      send({ type: 'shutdown' })
      return observations.map(
        (item) => `${item.kind}:${item.durationMs}:${item.watchdogGap?.durationMs ?? 'no gap'}`
      )
    }

    const recovered = 'heartbeat-stall:10000:no gap'
    const silence = 'watchdog-gap:60000:no gap'
    expect(await recordsWhen('starved')).toEqual([recovered, silence])
    expect(await recordsWhen('clock set back')).toEqual([recovered, silence])
    expect(await recordsWhen('sleeping')).toEqual([recovered])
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

  // Named loss: losing hang evidence when file workers stall, or leaving a recovered hang open after a failed direct save.
  it('persists stall, hang, and retried recovery to .final when async writes stall and a direct save fails', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    vi.setSystemTime(2_000_000)
    const markerPath = tempMarkerPath()
    const finalTmpPath = `${finalHangMarkerPath(markerPath)}.tmp`
    const { port, send } = createFakePort()
    const writes = createWriteTracker(markerPath)
    const machineStarted = Promise.withResolvers<ReturnType<typeof writes.readObservations>>()
    const captureStarted = Promise.withResolvers<ReturnType<typeof writes.readObservations>>()

    runWatchdog(
      { parentPid: 4343, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
      port,
      {
        syncFallback: true,
        renameFile: () => new Promise<never>(() => {}),
        captures: {
          capture: () => captureStarted.resolve(writes.readObservations()),
          shutdown: () => {}
        },
        readCompletedContext: async () => null,
        collectMachineSnapshot: () => {
          machineStarted.resolve(writes.readObservations())
          return new Promise<never>(() => {})
        }
      }
    )

    try {
      // Stall at 10 s: stalled async write falls back to `.final` after 250 ms before the probe starts.
      await vi.advanceTimersByTimeAsync(10_000 + hangMarker.HANG_MARKER_PERSIST_WAIT_MS)
      expect((await machineStarted.promise)?.observations).toMatchObject([
        { parentPid: 4343, tier: 'stall', selfRecovered: false }
      ])

      // Escalate to hang at 50 s: direct sync write persists hang before native sample capture starts.
      await vi.advanceTimersByTimeAsync(40_000)
      const hangAtCapture = await captureStarted.promise
      expect(hangAtCapture?.observations).toMatchObject([
        { parentPid: 4343, tier: 'hang', selfRecovered: false }
      ])
      expect(findUnrecoveredStall(hangAtCapture?.observations ?? [])).not.toBeNull()

      // Recovery save hits a disk error, fails the 5 s retry, then succeeds once the 15 s backoff elapses.
      mkdirSync(finalTmpPath)
      send({ type: 'heartbeat' })
      for (let step = 0; step < 2; step += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        send({ type: 'heartbeat' })
      }
      rmdirSync(finalTmpPath)
      for (let step = 0; step < 2; step += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        send({ type: 'heartbeat' })
      }
      expect(writes.readObservations()?.observations).toMatchObject([
        { parentPid: 4343, tier: 'hang', selfRecovered: false }
      ])
      await vi.advanceTimersByTimeAsync(5_000)
      const afterRetry = writes.readObservations()
      expect(afterRetry?.observations).toMatchObject([
        { parentPid: 4343, tier: 'hang', selfRecovered: true }
      ])
      expect(findUnrecoveredStall(afterRetry?.observations ?? [])).toBeNull()
    } finally {
      rmSync(finalTmpPath, { recursive: true, force: true })
      send({ type: 'shutdown' })
    }
  })

  // Named loss: a slow direct save splitting one hang into two stalls, or real sleep during a save reported as a freeze.
  it('darwin: keeps one hang when direct saves block past the sleep gap and ignores sleep during a save', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    vi.setSystemTime(3_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    const writes = createWriteTracker(markerPath)
    const realWrite = hangMarker.writeHangDetectionMarker
    let nextBlockMs = 0
    vi.spyOn(hangMarker, 'writeHangDetectionMarker').mockImplementation((path, marker) => {
      if (nextBlockMs > 0) {
        vi.setSystemTime(Date.now() + nextBlockMs)
        nextBlockMs = 0
      }
      realWrite(path, marker)
    })

    runWatchdog(
      { parentPid: 4444, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
      port,
      {
        renameFile: () => new Promise<never>(() => {}),
        captures: { capture: () => {}, shutdown: () => {} },
        readCompletedContext: async () => null,
        collectMachineSnapshot: () => new Promise<never>(() => {})
      }
    )

    try {
      // Stall at 10 s; fallback direct save blocks 18 s (> 15 s sleep gap) and must not split the freeze.
      nextBlockMs = 18_000
      await vi.advanceTimersByTimeAsync(10_000 + hangMarker.HANG_MARKER_PERSIST_WAIT_MS)
      await vi.advanceTimersByTimeAsync(40_000)

      // Recovery save spans a 15-minute sleep; waking up must not record a second freeze.
      nextBlockMs = 15 * 60_000
      send({ type: 'heartbeat' })
      await vi.advanceTimersByTimeAsync(5_000)
      send({ type: 'heartbeat' })
      await vi.advanceTimersByTimeAsync(5_000)

      const stored = writes.readObservations()
      expect(stored?.observations).toHaveLength(1)
      expect(stored?.observations[0]).toMatchObject({
        parentPid: 4444,
        tier: 'hang',
        selfRecovered: true
      })
      // 18 s blocked inside the direct save must not lengthen the recovered freeze's end time.
      expect(stored?.observations[0]?.resolution?.wallMs).toBe(3_050_250)
      expect(stored?.observations[0]?.watchdogGap).toBeUndefined()
      expect(findUnrecoveredStall(stored?.observations ?? [])).toBeNull()
    } finally {
      send({ type: 'shutdown' })
    }
  })
})
