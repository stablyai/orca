import { describe, expect, it } from 'vitest'
import {
  buildGateReport,
  compareRuns,
  compareRunsPairs,
  deriveFloors,
  formatTable
} from './fleet-gate-report.mjs'

const SEED = { workspaces: 1900, chatTabs: 1800, terminalTabs: 200 }
const MACHINE = 'x64 32c 64GB test-cpu'
const VALID_PROVENANCE = {
  version: 1,
  modes: { old: 'main', new: 'main' },
  platform: 'linux',
  machineClass: MACHINE,
  pairs: 4,
  seedSize: SEED,
  complete: true,
  undisturbed: true
}

function makePairedRuns(scenario, metricByPair, modes = null) {
  return metricByPair.flatMap(({ old: oldMetrics, new: newMetrics }, pair) =>
    (pair % 2 === 0 ? ['old', 'new'] : ['new', 'old']).map((arm) => ({
      arm,
      pair,
      census: SEED,
      ...(modes ? { mode: modes[arm] } : {}),
      windows: { [scenario]: { undriven: null, metrics: arm === 'old' ? oldMetrics : newMetrics } }
    }))
  )
}

describe('fleet-gate pair verdict', () => {
  it('fails a regression in every neighbouring pair that the best-vs-worst rule misses under drift', () => {
    const runs = makePairedRuns('combined-load', [
      { old: { typingEchoP95Ms: 4575 }, new: { typingEchoP95Ms: 4986 } },
      { old: { typingEchoP95Ms: 4000 }, new: { typingEchoP95Ms: 4582 } },
      { old: { typingEchoP95Ms: 3600 }, new: { typingEchoP95Ms: 3772 } },
      { old: { typingEchoP95Ms: 2443 }, new: { typingEchoP95Ms: 3169 } }
    ])
    const metrics = [
      { key: 'typingEchoP95Ms', label: 'typing echo p95 ms', scenarios: ['combined-load'] }
    ]
    const floors = {
      ...VALID_PROVENANCE,
      floors: { 'combined-load.typingEchoP95Ms': { floor: 200, baseline: 3800, judged: true } }
    }
    const rows = compareRunsPairs(runs, ['combined-load'], floors, {
      metrics,
      platform: 'linux',
      machineClass: MACHINE
    })
    expect(rows[0]).toMatchObject({ diff: 497, verdict: 'FAIL' })
    const report = formatTable({ rows, header: 'TEST', notes: [] })
    expect(report.result).toBe('FAIL')
    expect(report.text).toContain('RESULT: FAIL (combined-load typing echo p95 ms)')
  })

  it('passes within floor or better, shows info rows, and marks mixed pairs above floor INCOMPLETE', () => {
    const metrics = [
      {
        key: 'typingEchoP50Ms',
        label: 'typing echo median ms',
        scenarios: ['combined-load'],
        infoOnly: true
      },
      { key: 'typingEchoP95Ms', label: 'typing echo p95 ms', scenarios: ['combined-load'] },
      { key: 'appPssMb', label: 'app PSS MB', scenarios: ['combined-load'], linuxOnly: true },
      {
        key: 'appRssMb',
        label: 'app RSS MB',
        scenarios: ['combined-load'],
        linuxOnly: true,
        infoOnly: true
      }
    ]
    const floors = {
      ...VALID_PROVENANCE,
      floors: {
        'combined-load.typingEchoP95Ms': { floor: 100, baseline: 2000, judged: true },
        'combined-load.appPssMb': { floor: 50, baseline: 1500, judged: true }
      }
    }
    const passPairs = [
      [20, 18, 2000, 1995.1, 1500, 1520, 2100, 2230],
      [21, 19, 2010, 2004.3, 1510, 1530, 2110, 2240],
      [19, 17, 1990, 1985.4, 1490, 1510, 2090, 2220],
      [22, 20, 2020, 2010.8, 1505, 1525, 2105, 2235]
    ].map(([o50, n50, o95, n95, oPss, nPss, oRss, nRss]) => ({
      old: { typingEchoP50Ms: o50, typingEchoP95Ms: o95, appPssMb: oPss, appRssMb: oRss },
      new: { typingEchoP50Ms: n50, typingEchoP95Ms: n95, appPssMb: nPss, appRssMb: nRss }
    }))
    const passRows = compareRunsPairs(
      makePairedRuns('combined-load', passPairs),
      ['combined-load'],
      floors,
      { metrics, platform: 'linux', machineClass: MACHINE }
    )
    expect(passRows.map((row) => [row.metric.key, row.verdict])).toEqual([
      ['typingEchoP50Ms', 'info'],
      ['typingEchoP95Ms', 'ok'],
      ['appPssMb', 'ok'],
      ['appRssMb', 'info']
    ])
    expect(formatTable({ rows: passRows, header: 'TEST', notes: [] }).result).toBe('PASS')

    const noisyRuns = makePairedRuns('combined-load', [
      { old: { typingEchoP95Ms: 2000 }, new: { typingEchoP95Ms: 2484 } },
      { old: { typingEchoP95Ms: 2000 }, new: { typingEchoP95Ms: 1632 } },
      { old: { typingEchoP95Ms: 2000 }, new: { typingEchoP95Ms: 2347 } },
      { old: { typingEchoP95Ms: 2000 }, new: { typingEchoP95Ms: 2526 } }
    ])
    const noisyRows = compareRunsPairs(noisyRuns, ['combined-load'], floors, {
      metrics: [metrics[1]],
      platform: 'linux',
      machineClass: MACHINE
    })
    expect(noisyRows[0].verdict).toBe('INCOMPLETE (too noisy)')
    expect(formatTable({ rows: noisyRows, header: 'TEST', notes: [] }).result).toBe('INCOMPLETE')
  })

  it('derives unrounded floors, marks >10% floors open without plain PASS, and keeps legacy compareRuns', () => {
    const metrics = [
      { key: 'typingEchoP95Ms', label: 'typing echo p95 ms', scenarios: ['combined-load'] },
      { key: 'appPssMb', label: 'app PSS MB', scenarios: ['combined-load'], linuxOnly: true }
    ]
    // Unrounded floor 100.4 against baseline 1000 must stay >10% (rounding to 100 would falsely allow judging).
    const aaRuns = makePairedRuns('combined-load', [
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 1100.4, appPssMb: 1020 }
      },
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 899.6, appPssMb: 985 }
      },
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 1100.4, appPssMb: 1010 }
      },
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 899.6, appPssMb: 990 }
      }
    ])
    const derived = deriveFloors(aaRuns, ['combined-load'], {
      metrics,
      platform: 'linux',
      machineClass: MACHINE,
      complete: true,
      undisturbed: true
    })
    expect(derived.floors['combined-load.typingEchoP95Ms'].floor).toBeCloseTo(100.4, 5)
    expect(derived.floors['combined-load.typingEchoP95Ms'].judged).toBe(false)
    expect(derived.floors['combined-load.appPssMb']).toMatchObject({ floor: 12.5, judged: true })

    const candidateRuns = makePairedRuns(
      'combined-load',
      Array.from({ length: 4 }, () => ({
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 1010, appPssMb: 1005 }
      }))
    )
    const rows = compareRunsPairs(candidateRuns, ['combined-load'], derived, {
      metrics,
      platform: 'linux',
      machineClass: MACHINE
    })
    expect(rows.map((row) => row.verdict)).toEqual(['not judged here (floor > 10%)', 'ok'])
    const report = formatTable({ rows, header: 'TEST', notes: [] })
    expect(report.result).toBe('PASS')
    expect(report.open).toEqual(['combined-load.typingEchoP95Ms'])
    expect(report.text).toContain('RESULT: PASS (open: combined-load typing echo p95 ms)')

    const legacy = compareRuns(
      [
        { arm: 'old', windows: { idle: { undriven: null, metrics: { stallMaxMs: 50 } } } },
        { arm: 'new', windows: { idle: { undriven: null, metrics: { stallMaxMs: 50 } } } }
      ],
      ['idle']
    )
    expect(legacy.find((row) => row.metric.key === 'stallMaxMs')?.verdict).toBe('ok')
  })

  it('rejects a foreign floors file and marks missing floors or missing display numbers INCOMPLETE', () => {
    const metrics = [
      { key: 'typingEchoP95Ms', label: 'typing echo p95 ms', scenarios: ['combined-load'] },
      { key: 'appPssMb', label: 'app PSS MB', scenarios: ['combined-load'], linuxOnly: true },
      {
        key: 'appRssMb',
        label: 'app RSS MB',
        scenarios: ['combined-load'],
        linuxOnly: true,
        infoOnly: true
      }
    ]
    const runs = makePairedRuns(
      'combined-load',
      Array.from({ length: 4 }, () => ({
        old: { typingEchoP95Ms: 1000, appPssMb: 1000, appRssMb: 1500 },
        new: { typingEchoP95Ms: 1005, appPssMb: 1005, appRssMb: 1510 }
      }))
    )
    const validFloors = {
      ...VALID_PROVENANCE,
      floors: {
        'combined-load.typingEchoP95Ms': { floor: 50, baseline: 1000, judged: true },
        'combined-load.appPssMb': { floor: 50, baseline: 1000, judged: true }
      }
    }
    const opts = { metrics, platform: 'linux', machineClass: MACHINE }

    for (const [override, expectedMatch] of [
      [{ modes: { old: 'backend', new: 'backend' } }, /modes/],
      [{ platform: 'darwin' }, /platform/],
      [{ machineClass: 'arm64 10c 16GB Apple M4' }, /machineClass/],
      [{ pairs: 2 }, /pairs/],
      [{ seedSize: { workspaces: 57, chatTabs: 30, terminalTabs: 30 } }, /seedSize/],
      [{ complete: false }, /complete/],
      [{ undisturbed: false }, /undisturbed/]
    ]) {
      expect(() =>
        compareRunsPairs(runs, ['combined-load'], { ...validFloors, ...override }, opts)
      ).toThrow(expectedMatch)
    }

    // Missing floor for one scored metric cannot silently PASS when another row passes.
    const partialFloors = {
      ...VALID_PROVENANCE,
      floors: { 'combined-load.typingEchoP95Ms': { floor: 50, baseline: 1000, judged: true } }
    }
    const partialRows = compareRunsPairs(runs, ['combined-load'], partialFloors, opts)
    expect(partialRows.find((r) => r.metric.key === 'appPssMb')?.verdict).toBe(
      'not judged here (no floor)'
    )
    expect(formatTable({ rows: partialRows, header: 'TEST', notes: [] }).result).toBe('INCOMPLETE')

    // Missing display-only metric (e.g. Linux RSS) makes the result INCOMPLETE, never PASS.
    const missingRssRuns = makePairedRuns(
      'combined-load',
      Array.from({ length: 4 }, () => ({
        old: { typingEchoP95Ms: 1000, appPssMb: 1000, appRssMb: 1500 },
        new: { typingEchoP95Ms: 1005, appPssMb: 1005, appRssMb: Number.NaN }
      }))
    )
    const missingRssRows = compareRunsPairs(missingRssRuns, ['combined-load'], validFloors, opts)
    expect(missingRssRows.find((r) => r.metric.key === 'appRssMb')?.verdict).toBe('n/a')
    expect(formatTable({ rows: missingRssRows, header: 'TEST', notes: [] }).result).toBe(
      'INCOMPLETE'
    )
  })

  it('always fails a single main block above 50 ms in backend mode and reports clock endpoints', () => {
    const oneSpike = makePairedRuns(
      'streaming',
      [
        { old: { stallMaxMs: 240 }, new: { stallMaxMs: 8 } },
        { old: { stallMaxMs: 210 }, new: { stallMaxMs: 51 } },
        { old: { stallMaxMs: 190 }, new: { stallMaxMs: 6 } },
        { old: { stallMaxMs: 205 }, new: { stallMaxMs: 9 } }
      ],
      { old: 'main', new: 'backend' }
    )
    const spikeRows = compareRunsPairs(oneSpike, ['streaming'], null, {
      platform: 'linux',
      machineClass: MACHINE
    })
    expect(spikeRows.find((r) => r.metric.key === 'stallMaxMs')?.verdict).toBe(
      'FAIL (>50 ms in backend)'
    )
    expect(formatTable({ rows: spikeRows, header: 'TEST', notes: [] }).result).toBe('FAIL')

    const mainOnly = makePairedRuns(
      'streaming',
      [
        { old: { stallMaxMs: 240 }, new: { stallMaxMs: 65 } },
        { old: { stallMaxMs: 210 }, new: { stallMaxMs: 55 } }
      ],
      { old: 'main', new: 'main' }
    )
    expect(
      compareRunsPairs(mainOnly, ['streaming'], null, {
        platform: 'linux',
        machineClass: MACHINE
      }).find((r) => r.metric.key === 'stallMaxMs')?.verdict
    ).toBe('not judged here (no floor)')

    const cleanRuns = [0, 1].flatMap((pair) =>
      ['old', 'new'].map((arm) => ({
        arm,
        pair,
        census: SEED,
        mode: arm === 'old' ? 'main' : 'backend',
        frameRate: { fps: 60, medianIntervalMs: 16.7, ok: true },
        notes: [],
        incomplete: [],
        windows: {
          start: { undriven: null, driven: { note: 'ok' }, metrics: { startMs: 2000 } },
          switch: {
            undriven: null,
            driven: { note: 'ok' },
            metrics: { switchMs: 42, longTaskMsPerSec: 0, stallMaxMs: arm === 'old' ? 80 : 12 }
          },
          'chat-open': {
            undriven: null,
            driven: { note: 'ok' },
            metrics: { chatOpenMs: 65, longTaskMsPerSec: 0, stallMaxMs: arm === 'old' ? 60 : 10 }
          }
        }
      }))
    )
    const floors = {
      ...VALID_PROVENANCE,
      pairs: 2,
      floors: {
        'start.startMs': { floor: 100, baseline: 2000, judged: true },
        'switch.switchMs': { floor: 4, baseline: 42, judged: true },
        'switch.longTaskMsPerSec': { floor: 0, baseline: 0, judged: true },
        'switch.stallMaxMs': { floor: 5, baseline: 80, judged: true },
        'chat-open.chatOpenMs': { floor: 5, baseline: 65, judged: true },
        'chat-open.longTaskMsPerSec': { floor: 0, baseline: 0, judged: true },
        'chat-open.stallMaxMs': { floor: 5, baseline: 60, judged: true }
      }
    }
    const rows = compareRunsPairs(cleanRuns, ['start', 'switch', 'chat-open'], floors, {
      platform: 'linux',
      machineClass: MACHINE
    })
    const report = buildGateReport({
      oldSha: 'aaaaaaaaaaa',
      newSha: 'aaaaaaaaaaa',
      modes: { old: 'main', new: 'backend' },
      hasModes: true,
      options: { runs: 2, force: false, seed: '/seed' },
      windowScenarios: ['switch', 'chat-open'],
      runs: cleanRuns,
      bursts: [],
      chatMemory: [],
      soak: [],
      rows,
      seed: { receipt: null },
      hot: [],
      machineClass: MACHINE,
      platform: 'linux',
      virtualDisplay: { display: ':99' }
    })
    expect(report.result).toBe('PASS')
    expect(report.text).toContain('frame rate (no load): old=60 fps, 60 fps, new=60 fps, 60 fps')
    expect(report.text).toContain('clock start:')
    expect(report.text).toContain('clock terminalTyping:')
    expect(report.text).toContain('clock switch:')
    expect(report.text).toContain('clock chatOpen:')
  })
})
