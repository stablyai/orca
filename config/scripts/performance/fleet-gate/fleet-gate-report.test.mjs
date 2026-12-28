import { describe, expect, it } from 'vitest'
import { compareRuns, compareRunsPairs, deriveFloors, formatTable } from './fleet-gate-report.mjs'

function makePairedRuns(scenario, metricByPair) {
  return metricByPair.flatMap(({ old: oldMetrics, new: newMetrics }, pair) =>
    (pair % 2 === 0 ? ['old', 'new'] : ['new', 'old']).map((arm) => ({
      arm,
      pair,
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
      version: 1,
      pairs: 4,
      floors: { 'combined-load.typingEchoP95Ms': { floor: 200, baseline: 3800, judged: true } }
    }
    const rows = compareRunsPairs(runs, ['combined-load'], floors, { metrics })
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
      version: 1,
      pairs: 4,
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
      {
        metrics,
        platform: 'linux'
      }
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
      metrics: [metrics[1]]
    })
    expect(noisyRows[0].verdict).toBe('INCOMPLETE (too noisy)')
    expect(formatTable({ rows: noisyRows, header: 'TEST', notes: [] }).result).toBe('INCOMPLETE')
  })

  it('derives floors, marks >10% floors not judged without plain PASS, and guards pair-count mismatch', () => {
    const metrics = [
      { key: 'typingEchoP95Ms', label: 'typing echo p95 ms', scenarios: ['combined-load'] },
      { key: 'appPssMb', label: 'app PSS MB', scenarios: ['combined-load'], linuxOnly: true }
    ]
    const aaRuns = makePairedRuns('combined-load', [
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 1180, appPssMb: 1020 }
      },
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 850, appPssMb: 985 }
      },
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 1120, appPssMb: 1010 }
      },
      {
        old: { typingEchoP95Ms: 1000, appPssMb: 1000 },
        new: { typingEchoP95Ms: 840, appPssMb: 990 }
      }
    ])
    const derived = deriveFloors(aaRuns, ['combined-load'], { metrics, platform: 'linux' })
    expect(derived.floors['combined-load.typingEchoP95Ms']).toMatchObject({
      floor: 155,
      judged: false
    })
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
      platform: 'linux'
    })
    expect(rows.map((row) => row.verdict)).toEqual(['not judged here (floor > 10%)', 'ok'])
    const report = formatTable({ rows, header: 'TEST', notes: [] })
    expect(report.result).toBe('PASS')
    expect(report.open).toEqual(['combined-load.typingEchoP95Ms'])
    expect(report.text).toContain('RESULT: PASS (open: combined-load typing echo p95 ms)')

    const mismatch = compareRunsPairs(candidateRuns.slice(0, 4), ['combined-load'], derived, {
      metrics,
      platform: 'linux'
    })
    expect(mismatch[1].verdict).toBe('not judged here (floors for 4 pairs)')
    expect(formatTable({ rows: mismatch, header: 'TEST', notes: [] }).result).toBe('INCOMPLETE')

    const legacy = compareRuns(
      [
        { arm: 'old', windows: { idle: { undriven: null, metrics: { stallMaxMs: 50 } } } },
        { arm: 'new', windows: { idle: { undriven: null, metrics: { stallMaxMs: 50 } } } }
      ],
      ['idle']
    )
    expect(legacy.find((row) => row.metric.key === 'stallMaxMs')?.verdict).toBe('ok')
  })
})
