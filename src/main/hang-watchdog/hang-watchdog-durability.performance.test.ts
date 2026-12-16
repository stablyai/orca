import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MainToHangWatchdogWorkerMessage } from './hang-watchdog-worker-protocol'
import { runWatchdog } from './main-thread-hang-watchdog-entry'

// Perf contract guarding STA-29111 (PR 1): healthy watchdog ticks perform 0 disk writes at N=10
// and 10N=100, multi-minute hang ticks stay bounded at <= 1 write per 30 s after the initial 60 s
// window, and 0 external capture/snapshot spawns occur before the marker write settles.

const dirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempMarkerPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hang-watchdog-scale-'))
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

describe('hang watchdog disk-write and spawn scale contract', () => {
  it('performs 0 disk writes while healthy at N=10 and 10N=100 ticks', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    vi.setSystemTime(10_000_000)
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
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
    vi.setSystemTime(20_000_000)
    const markerPath = tempMarkerPath()
    const { port, send } = createFakePort()
    let settledWrites = 0
    let spawnsBeforeMarkerSettled = 0
    const writeWaiters: (() => void)[] = []
    const captureStarted = Promise.withResolvers<void>()
    const machineStarted = Promise.withResolvers<void>()

    const waitForWriteCount = async (target: number): Promise<void> => {
      while (settledWrites < target) {
        await new Promise<void>((resolve) => writeWaiters.push(resolve))
      }
      await Promise.resolve()
      await Promise.resolve()
    }

    runWatchdog({ parentPid: 7002, markerPath, timeoutMs: 45_000, checkIntervalMs: 5_000 }, port, {
      renameFile: async (from, to) => {
        await rename(from, to)
        settledWrites += 1
        for (const resolve of writeWaiters.splice(0)) {
          resolve()
        }
      },
      captures: {
        capture: () => {
          if (settledWrites === 0) {
            spawnsBeforeMarkerSettled += 1
          }
          captureStarted.resolve()
        },
        shutdown: () => {}
      },
      readCompletedContext: async () => null,
      collectMachineSnapshot: () => {
        if (settledWrites === 0) {
          spawnsBeforeMarkerSettled += 1
        }
        machineStarted.resolve()
        return new Promise<never>(() => {})
      }
    })

    try {
      // Escalate to tier: 'hang' at 50 s (write #1 before probes, then enrichment completedSpans write #2).
      await vi.advanceTimersByTimeAsync(50_000)
      await waitForWriteCount(1)
      await captureStarted.promise
      await machineStarted.promise
      await waitForWriteCount(2)
      expect(spawnsBeforeMarkerSettled).toBe(0)
      expect(settledWrites).toBe(2)

      // Finish the initial 60 s fast-tick window (11 writes at 55 s..105 s; 110 s starts 30 s cadence).
      for (let tick = 1; tick <= 12; tick += 1) {
        const expected = tick <= 11 ? 2 + tick : 13
        await vi.advanceTimersByTimeAsync(5_000)
        await waitForWriteCount(expected)
      }
      const baselineAfterFastWindow = settledWrites
      expect(baselineAfterFastWindow).toBe(13)

      // Measure sustained hang ticks at N=10 (50 s) and 10N=100 (500 s) past the fast window.
      let writesAtN10 = 0
      for (let tick = 1; tick <= 100; tick += 1) {
        await vi.advanceTimersByTimeAsync(5_000)
        // Expected write ticks: 135 s (tick 5), 165 s (tick 11), ..., i.e. every 6 ticks starting at tick 5.
        if (tick >= 5 && (tick - 5) % 6 === 0) {
          await waitForWriteCount(baselineAfterFastWindow + Math.floor((tick - 5) / 6) + 1)
        }
        if (tick === 10) {
          writesAtN10 = settledWrites - baselineAfterFastWindow
        }
      }
      const writesAtN100 = settledWrites - baselineAfterFastWindow

      // 30 s cadence over 50 s (10 ticks) -> 1 write; over 500 s (100 ticks) -> 16 writes (<= 1 per 30 s).
      expect(writesAtN10).toBe(1)
      expect(writesAtN100).toBe(16)
      expect(spawnsBeforeMarkerSettled).toBe(0)
    } finally {
      send({ type: 'shutdown' })
    }
  })
})
