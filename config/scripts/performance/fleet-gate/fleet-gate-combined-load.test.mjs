import { describe, expect, it } from 'vitest'
import {
  COMBINED_CHATS,
  COMBINED_TERMINALS,
  mergeMainSnapshots,
  mergeRendererSnapshots,
  percentile,
  summarizeEchoLatencies,
  validateCombinedLoadRun
} from './fleet-gate-combined-load.mjs'
import { compareRuns, formatTable, METRICS, windowMetrics } from './fleet-gate-report.mjs'
import { parseArgs } from './fleet-gate-args.mjs'

function makeBaseMetrics(overrides = {}) {
  const base = Object.fromEntries(METRICS.map(({ key }) => [key, 1]))
  return {
    ...base,
    typingEchoP99Ms: 3.2,
    rendererBusyPct: 22.5,
    framesOver50: 0,
    ...overrides
  }
}

describe('fleet gate combined-load', () => {
  it('accepts combined-load in --scenarios argument parsing', () => {
    const parsed = parseArgs(['--scenarios', 'combined-load'])
    expect(parsed.scenarios).toEqual(['combined-load'])
  })

  it('computes nearest-rank percentiles and latency summaries', () => {
    expect(Number.isNaN(percentile([], 99))).toBe(true)
    const samples = Array.from({ length: 100 }, (_, index) => index + 1)
    expect(percentile(samples, 50)).toBe(50)
    expect(percentile(samples, 95)).toBe(95)
    expect(percentile(samples, 99)).toBe(99)
    expect(summarizeEchoLatencies([12.34, 2.1, 45.67])).toEqual({
      count: 3,
      p50: 12.3,
      p95: 45.7,
      p99: 45.7,
      max: 45.7
    })
  })

  it('merges multi-segment main and renderer snapshots and computes renderer busy %', () => {
    const main = mergeMainSnapshots([
      {
        invokeCounted: true,
        out: { n: 100, bytes: 1000, noop: 5 },
        in: { n: 20, bytes: 200 },
        outByChannel: { 'pty:sideEffect': { n: 80, bytes: 800, noop: 2 } },
        inByChannel: { 'pty:write': { n: 15, bytes: 150, noop: 0 } },
        stalls100: 1,
        stalls500: 0,
        stallMaxMs: 120,
        loopDelayP99Ms: 18,
        heapUsedMb: 200
      },
      {
        invokeCounted: true,
        out: { n: 50, bytes: 500, noop: 3 },
        in: { n: 10, bytes: 100 },
        outByChannel: { 'pty:sideEffect': { n: 40, bytes: 400, noop: 1 } },
        inByChannel: { 'pty:write': { n: 5, bytes: 50, noop: 0 } },
        stalls100: 2,
        stalls500: 1,
        stallMaxMs: 540,
        loopDelayP99Ms: 25,
        heapUsedMb: 210
      }
    ])
    const renderer = mergeRendererSnapshots([
      {
        pubs: 40,
        wakeups: 400,
        noop: 2,
        longN: 1,
        longMs: 60,
        longMax: 60,
        framesOver50: 2,
        frameCount: 600,
        taskDurationSec: 3,
        heapUsedMb: 300
      },
      {
        pubs: 60,
        wakeups: 600,
        noop: 4,
        longN: 2,
        longMs: 140,
        longMax: 80,
        framesOver50: 1,
        frameCount: 600,
        taskDurationSec: 4.5,
        heapUsedMb: 310
      }
    ])
    const metrics = windowMetrics(main, { ...renderer, typingEchoP99Ms: 4.2 }, 30_000)
    expect(metrics.outPerSec).toBe(5)
    expect(metrics.stalls100).toBe(3)
    expect(metrics.stallMaxMs).toBe(540)
    expect(metrics.rendererBusyPct).toBeCloseTo(25, 5)
    expect(metrics.framesOver50).toBe(3)
    expect(metrics.typingEchoP99Ms).toBe(4.2)
  })

  it('scopes combined-load metrics to combined-load and fails regressions vs OLD', () => {
    const idleRows = compareRuns(
      [
        { arm: 'old', storeMeasured: true, windows: { idle: { metrics: makeBaseMetrics() } } },
        { arm: 'new', storeMeasured: true, windows: { idle: { metrics: makeBaseMetrics() } } }
      ],
      ['idle']
    )
    expect(idleRows.map((row) => row.metric.key)).not.toContain('typingEchoP99Ms')
    expect(idleRows.map((row) => row.metric.key)).not.toContain('rendererBusyPct')
    expect(idleRows.map((row) => row.metric.key)).not.toContain('framesOver50')

    const passingRuns = [
      {
        arm: 'old',
        storeMeasured: true,
        windows: { 'combined-load': { metrics: makeBaseMetrics() } }
      },
      {
        arm: 'new',
        storeMeasured: true,
        windows: {
          'combined-load': {
            metrics: makeBaseMetrics({
              typingEchoP99Ms: 4.1,
              rendererBusyPct: 24,
              framesOver50: 1
            })
          }
        }
      }
    ]
    const passReport = formatTable({
      rows: compareRuns(passingRuns, ['combined-load']),
      header: 'test',
      notes: []
    })
    expect(passReport.result).toBe('PASS')
    expect(passReport.text).toContain('typing echo p99 ms')
    expect(passReport.text).toContain('renderer busy %')
    expect(passReport.text).toContain('frames >50ms')

    const regressedRuns = [
      {
        arm: 'old',
        storeMeasured: true,
        windows: {
          'combined-load': {
            metrics: makeBaseMetrics({ typingEchoP99Ms: 2.9, rendererBusyPct: 23, framesOver50: 0 })
          }
        }
      },
      {
        arm: 'new',
        storeMeasured: true,
        windows: {
          'combined-load': {
            metrics: makeBaseMetrics({
              typingEchoP99Ms: 4029,
              rendererBusyPct: 95,
              framesOver50: 1022
            })
          }
        }
      }
    ]
    const failReport = formatTable({
      rows: compareRuns(regressedRuns, ['combined-load']),
      header: 'test',
      notes: []
    })
    expect(failReport.result).toBe('FAIL')
    expect(failReport.text).toContain('combined-load typing echo p99 ms')
    expect(failReport.text).toContain('combined-load renderer busy %')
    expect(failReport.text).toContain('combined-load frames >50ms')
  })

  it('rejects missing echoes, failed chat launches, dropped streams, and failed cleanup', () => {
    const healthySegment = (name) => ({
      name,
      elapsedMs: 15_000,
      main: {
        chatStatusFrames: 300,
        outByChannel: {
          'pty:sideEffect': { n: 1_500 },
          'runtime:subscription:desktop-1': { n: 2_000 }
        }
      }
    })
    const healthyInput = {
      startedTerminals: COMBINED_TERMINALS,
      activeTitleStreams: 24,
      chatBurst: {
        requested: COMBINED_CHATS,
        sessionIds: Array.from({ length: COMBINED_CHATS }, (_, index) => `s-${String(index)}`),
        refused: []
      },
      launchedChats: COMBINED_CHATS,
      terminalResult: { samples: [10, 12], sent: 2, echoed: 2, stalled: 0, error: null },
      composerResult: { samples: [14, 16], sent: 2, echoed: 2, stalled: 0, error: null },
      segments: [healthySegment('terminal'), healthySegment('composer')],
      renderer: { taskDurationSec: 5, frameCount: 300 },
      cleanupSummary: { failedSleeps: 0, stoppedSessions: COMBINED_CHATS }
    }
    expect(validateCombinedLoadRun(healthyInput)).toEqual([])

    expect(
      validateCombinedLoadRun({
        ...healthyInput,
        terminalResult: { samples: [10_000, 7_000], sent: 2, echoed: 0, stalled: 2, error: null }
      })
    ).toEqual([expect.stringContaining('timed out without echoing')])

    expect(
      validateCombinedLoadRun({
        ...healthyInput,
        chatBurst: { requested: COMBINED_CHATS, sessionIds: [], refused: ['refused'] },
        launchedChats: COMBINED_CHATS
      })
    ).toEqual([expect.stringContaining('streaming chat launch incomplete')])

    expect(
      validateCombinedLoadRun({
        ...healthyInput,
        segments: [
          healthySegment('terminal'),
          {
            name: 'composer',
            elapsedMs: 15_000,
            main: {
              chatStatusFrames: 0,
              outByChannel: {
                'pty:sideEffect': { n: 1_500 },
                'runtime:subscription:unrelated': { n: 225 }
              }
            }
          }
        ]
      })
    ).toEqual([expect.stringContaining('streaming chat updates dropped')])

    expect(
      validateCombinedLoadRun({
        ...healthyInput,
        cleanupSummary: { failedSleeps: 3, stoppedSessions: 22 }
      })
    ).toEqual([expect.stringContaining('failed to stop 3 streaming chat workspace(s)')])
  })
})
