import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as hangMarker from './hang-detection-marker'
import { finalHangMarkerPath } from './hang-final-marker'
import { asHangObservations } from './hang-observations'
import type { MainToHangWatchdogWorkerMessage } from './hang-watchdog-worker-protocol'
import { runWatchdog } from './main-thread-hang-watchdog-entry'

// Perf contract guarding STA-29111: healthy watchdog ticks perform 0 disk writes at N=10
// and 10N=100, multi-minute hang ticks stay bounded at <= 1 write per 30 s after the initial 60 s
// window, failed marker writes back off across write/drain/retry paths, and 0 external probes spawn
// before the marker write settles.

const dirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempMarkerPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hang-watchdog-scale-'))
  dirs.push(dir)
  return join(dir, 'main-thread-hang.json')
}

function useFakeClock(now: number): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
  })
  vi.setSystemTime(now)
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

describe('hang watchdog disk-write and spawn scale contract', () => {
  it('performs 0 disk writes while healthy at N=10 and 10N=100 ticks', async () => {
    useFakeClock(10_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    let diskWrites = 0

    runWatchdog(
      { parentPid: 7001, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000, stallMs: 8_000 },
      port,
      {
        renameFile: async (from, to) => {
          diskWrites += 1
          await rename(from, to)
        },
        captures: { capture: () => {}, shutdown: () => {} },
        readCompletedContext: async () => null,
        collectMachineSnapshot: () => new Promise<never>(() => {})
      }
    )

    try {
      for (let tick = 1; tick <= 100; tick += 1) {
        send({ type: 'heartbeat' })
        await vi.advanceTimersByTimeAsync(5_000)
        if (tick === 10) {
          expect(diskWrites).toBe(0)
          expect(existsSync(markerPath)).toBe(false)
        }
      }
      expect(diskWrites).toBe(0)
      expect(existsSync(markerPath)).toBe(false)
      expect(existsSync(`${markerPath}.async.tmp`)).toBe(false)
    } finally {
      send({ type: 'shutdown' })
    }
  })

  it('bounds disk writes during sustained hang at N=10 and 10N=100 ticks and spawns 0 probes before marker settles', async () => {
    useFakeClock(20_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    let admittedWrites = 0
    let settledWrites = 0
    let spawnsBeforeMarkerSettled = 0
    const stores: ReturnType<typeof hangMarker.createHangObservationStore>[] = []
    const createStore = hangMarker.createHangObservationStore
    vi.spyOn(hangMarker, 'createHangObservationStore').mockImplementation((...args) => {
      const store = createStore(...args)
      stores.push(store)
      const count = (wrote: boolean): boolean => {
        admittedWrites += Number(wrote)
        return wrote
      }
      return {
        ...store,
        add: (...a) => count(store.add(...a)),
        update: (...a) => count(store.update(...a))
      }
    })
    const captureStarted = Promise.withResolvers<void>()
    const machineStarted = Promise.withResolvers<void>()

    runWatchdog({ parentPid: 7002, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000 }, port, {
      renameFile: async (from, to) => {
        await rename(from, to)
        settledWrites += 1
      },
      captures: {
        capture: () => {
          spawnsBeforeMarkerSettled += Number(settledWrites === 0)
          captureStarted.resolve()
        },
        shutdown: () => {}
      },
      readCompletedContext: async () => null,
      collectMachineSnapshot: () => {
        spawnsBeforeMarkerSettled += Number(settledWrites === 0)
        machineStarted.resolve()
        return new Promise<never>(() => {})
      }
    })

    try {
      // Escalate to tier: 'hang' at 50 s (write #1 before probes, then enrichment completedSpans write #2).
      await vi.advanceTimersByTimeAsync(50_000)
      await stores[0]?.waitSettled(5_000)
      await captureStarted.promise
      await machineStarted.promise
      await stores[0]?.waitSettled(5_000)
      expect([spawnsBeforeMarkerSettled, admittedWrites, settledWrites]).toEqual([0, 2, 2])

      // Finish the initial 60 s fast-tick window (11 writes at 55 s..105 s; 110 s starts 30 s cadence).
      for (let tick = 1; tick <= 12; tick += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        await stores[0]?.waitSettled(5_000)
      }
      const baselineAdmitted = admittedWrites
      const baselineSettled = settledWrites
      expect([baselineAdmitted, baselineSettled]).toEqual([13, 13])

      // Measure sustained hang ticks at N=10 (50 s) and 10N=100 (500 s) past the fast window.
      let writesAtN10 = 0
      for (let tick = 1; tick <= 100; tick += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        await stores[0]?.waitSettled(5_000)
        if (tick === 10) {
          writesAtN10 = admittedWrites - baselineAdmitted
        }
      }

      // 30 s cadence over 50 s (10 ticks) -> 1 write; over 500 s (100 ticks) -> 16 writes (<= 1 per 30 s).
      expect([
        writesAtN10,
        admittedWrites - baselineAdmitted,
        settledWrites - baselineSettled
      ]).toEqual([1, 16, 16])
      expect(spawnsBeforeMarkerSettled).toBe(0)
    } finally {
      // Resolve the stall before shutdown switches to the sync marker and stops waiting for renames.
      send({ type: 'heartbeat' })
      await stores[0]?.waitSettled(5_000)
      send({ type: 'shutdown' })
    }
  })

  it('backs off failing marker writes across write, queued drain, and retry while preserving clean-shutdown flush', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = 5_000_000
    vi.setSystemTime(start)
    const markerPath = tempMarkerPath()
    const attemptOffsets: number[] = []
    let shouldFail = true
    const marker = (omitted: number) => ({ version: 1 as const, observations: [], omitted })
    const readOmitted = (path: string) =>
      asHangObservations(hangMarker.readAvailableHangDetectionMarker(path))?.omitted
    const writer = hangMarker.createHangMarkerWriter(
      markerPath,
      hangMarker.writeHangDetectionMarker,
      async (from, to) => {
        attemptOffsets.push(Date.now() - start)
        if (shouldFail) {
          throw new Error('ENOSPC')
        }
        await rename(from, to)
      }
    )

    // Queued write while failing attempt is in flight must not immediately drain in finally.
    writer.write(marker(1))
    writer.write(marker(2))
    await writer.settled()
    expect(attemptOffsets).toEqual([0])

    for (let elapsed = 5_000; elapsed <= 680_000; elapsed += 5_000) {
      shouldFail = elapsed < 680_000
      vi.setSystemTime(start + elapsed)
      if (elapsed === 10_000 || elapsed === 30_000 || elapsed === 675_000) {
        writer.write(marker(elapsed))
      } else {
        writer.retryIfUnsettled(marker(elapsed))
      }
      await writer.settled()
    }
    expect(attemptOffsets).toEqual([0, 5_000, 20_000, 80_000, 380_000, 680_000])
    expect(readOmitted(markerPath)).toBe(675_000)

    // Successful write reset backoff to 5 s; clean shutdown flushPending still saves state during backoff.
    shouldFail = true
    vi.setSystemTime(start + 700_000)
    writer.write(marker(700_000))
    await writer.settled()
    vi.setSystemTime(start + 705_000)
    writer.retryIfUnsettled(marker(705_000))
    await writer.settled()
    vi.setSystemTime(start + 710_000)
    writer.write(marker(710_000))
    writer.flushPending(marker(710_000))
    expect(attemptOffsets.slice(-2)).toEqual([700_000, 705_000])
    expect(readOmitted(finalHangMarkerPath(markerPath))).toBe(710_000)
  })
})
