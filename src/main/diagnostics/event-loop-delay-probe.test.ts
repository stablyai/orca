import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setActiveSink, type TracerSink } from '../observability/tracer'
import { registerSystemResumeBroadcast } from '../power/system-resume-broadcast'
import {
  createEventLoopStallSummary,
  traceStallWindow,
  type EventLoopPowerSource,
  type EventLoopStallWindow
} from './event-loop-delay-probe'
import {
  enterSyncCall,
  exitSyncCall,
  longestSyncCall,
  recordSyncCallsOnThisThread,
  resetSyncCalls,
  resetSyncCallsForTests
} from './main-sync-calls'

afterEach(() => {
  resetSyncCallsForTests()
  setActiveSink(null)
})

function createMockPowerSource(initial?: {
  suspendCount?: number
  lastSuspendAtMs?: number | null
  lastResumeAtMs?: number | null
}): {
  source: EventLoopPowerSource
  set: (next: {
    suspendCount?: number
    lastSuspendAtMs?: number | null
    lastResumeAtMs?: number | null
  }) => void
} {
  let suspendCount = initial?.suspendCount ?? 0
  let lastSuspendAtMs: number | null = initial?.lastSuspendAtMs ?? null
  let lastResumeAtMs: number | null = initial?.lastResumeAtMs ?? null
  return {
    source: {
      suspendCount: () => suspendCount,
      timestamps: () => ({ lastSuspendAtMs, lastResumeAtMs })
    },
    set: (next) => {
      if (next.suspendCount !== undefined) {
        suspendCount = next.suspendCount
      }
      if (next.lastSuspendAtMs !== undefined) {
        lastSuspendAtMs = next.lastSuspendAtMs
      }
      if (next.lastResumeAtMs !== undefined) {
        lastResumeAtMs = next.lastResumeAtMs
      }
    }
  }
}

describe('event-loop-delay-probe sleep vs stall diagnostics', () => {
  it('tags a gap that overlaps a suspend/resume interval by event timestamp and leaves non-overlapping gaps untagged', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 10_000,
        reportableMaxGapMs: 100,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    // Sleep happened inside [0, 10_500] and resumed before the tick fired without pause() arriving first.
    power.set({ suspendCount: 1, lastSuspendAtMs: 200, lastResumeAtMs: 10_200 })
    summary.tick(10_500, 10, 1_700_000_010_500)
    // Window flush is held 1 tick for late-suspend recheck; next normal tick flushes it.
    expect(windows).toHaveLength(0)
    summary.tick(11_000, 12, 1_700_000_011_000)

    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapMs: 10_000,
      maxGapSleepOverlap: true,
      suspendsSinceLastTick: 1,
      maxGapWallDriftMs: 0
    })

    // A later gap well after that sleep must not inherit the old sleep overlap.
    summary.tick(22_000, 50, 1_700_000_022_000)
    summary.tick(22_500, 52, 1_700_000_022_500)

    expect(windows).toHaveLength(2)
    expect(windows[1]).toMatchObject({
      maxGapMs: 10_500,
      maxGapSleepOverlap: false,
      suspendsSinceLastTick: 0,
      maxGapWallDriftMs: 0
    })
  })

  it('re-checks one tick later so a suspend queued behind the gap still tags it', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 5_000,
        reportableMaxGapMs: 100,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    // Late tick lands before queued powerMonitor suspend/resume events are processed.
    summary.tick(10_500, 20, 1_700_000_010_500)
    expect(windows).toHaveLength(0)

    // Queued suspend and resume arrive immediately after the late tick.
    power.set({ suspendCount: 1, lastSuspendAtMs: 10_501, lastResumeAtMs: 10_502 })
    summary.pause()
    summary.resume(10_502, 21, 1_700_000_010_502)

    // Next tick performs the 1-tick recheck and flushes the deferred window with the sleep tag.
    summary.tick(11_002, 22, 1_700_000_011_002)

    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapMs: 10_000,
      maxGapSleepOverlap: true,
      suspendsSinceLastTick: 1
    })
  })

  it('flushes on the next tick when no queued suspend ever arrives (missed-event bound)', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 2_000,
        reportableMaxGapMs: 100,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    // Gap hits windowMs; flush is held strictly 1 tick.
    summary.tick(3_000, 500, 1_700_000_003_000)
    expect(windows).toHaveLength(0)

    // Even if another gap happens on the follow-up tick with no suspend, the deferred window flushes.
    summary.tick(5_500, 600, 1_700_000_005_500)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapSleepOverlap: false,
      suspendsSinceLastTick: 0
    })
  })

  it('distinguishes simulated sleep (wall-clock jump past monotonic) from a real sync file read with thread CPU', () => {
    // 1) Simulated macOS/Linux sleep via fake clocks: monotonic advances 2 s while wall clock jumps 22 s.
    const sleepPower = createMockPowerSource()
    const sleepWindows: EventLoopStallWindow[] = []
    const sleepSummary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 2_000,
        reportableMaxGapMs: 100,
        power: sleepPower.source
      },
      (window) => sleepWindows.push(window),
      1_700_000_000_000
    )
    sleepSummary.tick(2_500, 5, 1_700_000_022_500)
    sleepSummary.tick(3_000, 6, 1_700_000_023_000)

    expect(sleepWindows).toHaveLength(1)
    expect(sleepWindows[0]).toMatchObject({
      maxGapMs: 2_000,
      maxGapWallDriftMs: 20_000,
      maxGapSleepOverlap: false,
      suspendsSinceLastTick: 0
    })

    // 2) Real sync read wrapped in enterSyncCall/exitSyncCall produces wall vs thread CPU with ~0 drift and no sleep.
    const dir = mkdtempSync(join(tmpdir(), 'orca-stall-probe-'))
    const filePath = join(dir, 'payload.bin')
    try {
      writeFileSync(filePath, Buffer.alloc(2 * 1024 * 1024, 0x61))
      recordSyncCallsOnThisThread(true)
      const readPower = createMockPowerSource()
      const readWindows: EventLoopStallWindow[] = []
      const startedAt = Math.floor(performance.now()) - 500
      const startedWallAt = 1_700_000_000_000
      const readSummary = createEventLoopStallSummary(
        startedAt,
        {
          tickMs: 500,
          windowMs: 2_000,
          reportableMaxGapMs: 100,
          syncCalls: { longest: longestSyncCall, reset: resetSyncCalls },
          power: readPower.source
        },
        (window) => readWindows.push(window),
        startedWallAt
      )

      const call = enterSyncCall('fs.readFileSync', filePath)
      try {
        const bytes = readFileSync(filePath)
        expect(bytes.byteLength).toBe(2 * 1024 * 1024)
      } finally {
        exitSyncCall(call, 'fs.readFileSync', filePath)
      }

      const tickNow = startedAt + 2_000
      const tickWall = startedWallAt + 2_000
      readSummary.tick(tickNow, 15, tickWall)
      readSummary.tick(tickNow + 500, 16, tickWall + 500)

      expect(readWindows).toHaveLength(1)
      expect(readWindows[0]).toMatchObject({
        maxGapMs: 1_500,
        maxGapWallDriftMs: 0,
        maxGapSleepOverlap: false,
        suspendsSinceLastTick: 0
      })
      expect(readWindows[0]!.longGapSyncCall).toMatchObject({
        source: 'fs.readFileSync',
        label: filePath
      })
      expect(readWindows[0]!.longGapSyncCall!.durationMs).toBeGreaterThanOrEqual(0)
      expect(typeof readWindows[0]!.longGapSyncCall!.cpuMs).toBe('number')
      expect(readWindows[0]!.longGapSyncCall!.cpuMs).toBeGreaterThanOrEqual(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('emits sleep, drift, sync-call CPU and idle/battery attributes on eventLoop.stalls spans', () => {
    const records: unknown[] = []
    const sink: TracerSink = {
      push: (record) => {
        records.push(record)
      },
      flush: () => {},
      close: () => {}
    }
    setActiveSink(sink)

    const trace = traceStallWindow('main', () => ({
      systemIdleState: 'locked',
      onBatteryPower: true
    }))
    trace({
      windowMs: 60_000,
      maxGapMs: 10_200,
      maxGapCpuMs: 42,
      stallsSeen: 1,
      stalledMsSeen: 10_200,
      cpuMs: 120,
      uncountedMaxGapMs: 0,
      idleTickMaxCpuMs: 0,
      longGapStartedAtMs: 1_000,
      longGapSyncCall: {
        source: 'fs.readFileSync',
        label: '/tmp/orca-profile-index.json',
        startedAtMs: 1_010,
        durationMs: 8_600,
        cpuMs: 12
      },
      maxGapWallDriftMs: 3,
      maxGapSleepOverlap: true,
      suspendsSinceLastTick: 1
    })

    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      name: 'eventLoop.stalls',
      attributes: {
        'eventLoop.process': 'main',
        'eventLoop.maxGapWallDriftMs': 3,
        'eventLoop.maxGapSleepOverlap': true,
        'eventLoop.suspendsSinceLastTick': 1,
        'eventLoop.longGapSyncCall': 'fs.readFileSync: orca-profile-index.json',
        'eventLoop.longGapSyncCallMs': 8_600,
        'eventLoop.longGapSyncCallCpuMs': 12,
        'host.systemIdleState': 'locked',
        'host.onBatteryPower': true
      }
    })
  })

  it('still performs the 1-tick late-suspend recheck after canReport transitions from false to true', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    let sinkReady = false
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 2_000,
        reportableMaxGapMs: 100,
        canReport: () => sinkReady,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    // Gap lands while canReport is false; must not consume the 1-tick recheck budget.
    summary.tick(3_000, 10, 1_700_000_003_000)
    summary.tick(3_500, 11, 1_700_000_003_500)
    expect(windows).toHaveLength(0)

    // Once sink is ready and a larger gap lands, flush still waits 1 tick so a queued suspend tags it.
    sinkReady = true
    summary.tick(8_000, 15, 1_700_000_008_000)
    expect(windows).toHaveLength(0)

    power.set({ suspendCount: 1, lastSuspendAtMs: 8_001, lastResumeAtMs: 8_002 })
    summary.pause()
    summary.resume(8_002, 16, 1_700_000_008_002)
    summary.tick(8_502, 17, 1_700_000_008_502)

    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapMs: 4_000,
      maxGapSleepOverlap: true,
      suspendsSinceLastTick: 1
    })
  })

  it('does not attribute a separate later sleep to an earlier CPU stall during the 1-tick recheck', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 60_000,
        reportableMaxGapMs: 100,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    for (let t = 500; t <= 59_000; t += 500) {
      summary.tick(t, 100, 1_700_000_000_000 + t)
    }
    // CPU stall ends at 60_500 (gap = 1_000 ms).
    summary.tick(60_500, 1_100, 1_700_000_060_500)
    expect(windows).toHaveLength(0)

    // Separate sleep starts 100 ms AFTER the CPU stall tick ended.
    power.set({ suspendCount: 1, lastSuspendAtMs: 60_600, lastResumeAtMs: 61_600 })
    summary.pause()
    summary.resume(61_600, 1_100, 1_700_000_061_600)
    summary.tick(62_100, 1_102, 1_700_000_062_100)

    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapMs: 1_000,
      maxGapSleepOverlap: false,
      suspendsSinceLastTick: 0
    })
  })

  it('gives a second larger gap on a deferred tick its own 1-tick late-suspend recheck', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 2_000,
        reportableMaxGapMs: 100,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    // First gap hits windowMs -> deferred 1 tick.
    summary.tick(2_500, 20, 1_700_000_002_500)
    expect(windows).toHaveLength(0)

    // Second larger gap lands on the deferred tick -> flushes first window, starts new window with its own recheck.
    summary.tick(5_500, 30, 1_700_000_005_500)
    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapMs: 2_000,
      maxGapSleepOverlap: false,
      suspendsSinceLastTick: 0
    })

    // Queued suspend arrives right after the second gap tick.
    power.set({ suspendCount: 1, lastSuspendAtMs: 5_501, lastResumeAtMs: 5_502 })
    summary.pause()
    summary.resume(5_502, 31, 1_700_000_005_502)
    summary.tick(6_002, 32, 1_700_000_006_002)

    expect(windows).toHaveLength(2)
    expect(windows[1]).toMatchObject({
      maxGapMs: 2_500,
      maxGapSleepOverlap: true,
      suspendsSinceLastTick: 1
    })
  })

  it('preserves wall-drift and sleep metadata on uncounted gaps at or above maxCountedGapMs', () => {
    const power = createMockPowerSource()
    const windows: EventLoopStallWindow[] = []
    const summary = createEventLoopStallSummary(
      0,
      {
        tickMs: 500,
        windowMs: 60_000,
        reportableMaxGapMs: 100,
        maxCountedGapMs: 60_000,
        power: power.source
      },
      (window) => windows.push(window),
      1_700_000_000_000
    )

    summary.tick(60_000, 10, 1_700_000_360_000)
    summary.tick(60_500, 11, 1_700_000_360_500)

    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      maxGapMs: 0,
      uncountedMaxGapMs: 59_500,
      maxGapWallDriftMs: 300_000,
      maxGapSleepOverlap: false,
      suspendsSinceLastTick: 0
    })
  })

  it('subscribes and cleans up platform-supported standby powerMonitor listeners', () => {
    const winSource = new EventEmitter()
    const unsubscribeWin = registerSystemResumeBroadcast({
      resumeSource: winSource,
      getWindows: () => [],
      platform: 'win32'
    })
    expect(winSource.listenerCount('lock-screen')).toBe(1)
    expect(winSource.listenerCount('unlock-screen')).toBe(1)
    expect(winSource.listenerCount('speed-limit-change')).toBe(1)
    expect(winSource.listenerCount('user-did-resign-active')).toBe(0)
    expect(winSource.listenerCount('thermal-state-change')).toBe(0)
    unsubscribeWin()
    expect(winSource.listenerCount('lock-screen')).toBe(0)
    expect(winSource.listenerCount('unlock-screen')).toBe(0)
    expect(winSource.listenerCount('speed-limit-change')).toBe(0)

    const macSource = new EventEmitter()
    const unsubscribeMac = registerSystemResumeBroadcast({
      resumeSource: macSource,
      getWindows: () => [],
      platform: 'darwin'
    })
    expect(macSource.listenerCount('user-did-resign-active')).toBe(1)
    expect(macSource.listenerCount('thermal-state-change')).toBe(1)
    expect(macSource.listenerCount('lock-screen')).toBe(0)
    unsubscribeMac()
    expect(macSource.listenerCount('user-did-resign-active')).toBe(0)
    expect(macSource.listenerCount('thermal-state-change')).toBe(0)
  })
})
