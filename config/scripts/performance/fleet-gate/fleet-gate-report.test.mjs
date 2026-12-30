import { expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pairedRows, formatTable } from './fleet-gate-report.mjs'

it('judges neighbouring pairs against complete, unrounded normal calibration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-'))
  const floors = path.join(dir, 'floors.json')
  const census = { workspaces: 56, terminalTabs: 30, chatTabs: 30 }
  const judge = (deltas, options = { floors }, mode = 'main') => {
    const runs = deltas.flatMap((delta, i) =>
      (i % 2 ? ['new', 'old'] : ['old', 'new']).map((arm) => ({
        arm,
        census,
        machine: {},
        startBlock: 75,
        mode: arm === 'old' ? 'main' : mode,
        windows: {
          start: { metrics: { startMs: 100 } },
          typing: {
            undriven: options.undriven && arm === 'new',
            metrics: {
              stallMaxMs: arm === 'new' && mode === 'backend' ? (options.interval ?? 60.01) : 10,
              longTaskMsPerSec: 100 + i * 20 + (arm === 'old' ? 0 : delta)
            }
          }
        }
      }))
    )
    const incomplete = []
    const rows = pairedRows(
      runs,
      ['typing'],
      { ...options, oldMode: 'main', newMode: mode, runs: 4 },
      [],
      incomplete
    )
    return formatTable({ rows, header: '', notes: [], incomplete }).result
  }
  try {
    expect(judge([1.4, 1.4, 1.4, 1.4], { writeFloors: floors })).toBe('PASS')
    const saved = fs.readFileSync(floors, 'utf8')
    expect(judge([30, 30, 30, 30], { writeFloors: floors })).toBe('INCOMPLETE')
    expect(fs.readFileSync(floors, 'utf8')).toBe(saved)
    expect(judge([2, 2, 2, 2], { floors, undriven: true })).toBe('INCOMPLETE')
    expect(judge([2, 2, 2, 2])).toBe('FAIL')
    expect(judge([2, 2, -1, 2])).toBe('INCOMPLETE')
    expect(judge([-100, 1, 1, 100])).toBe('INCOMPLETE')
    expect(judge([-0.5, 0.5, 0.2, -0.1])).toBe('PASS')
    expect(judge([1.39, 1.39, 1.39, 1.39])).toBe('PASS')
    expect(judge([1, 1, 1, Number.NaN])).toBe('INCOMPLETE')
    expect(judge([0, 0, 0, 0], { interval: 60 }, 'backend')).toBe('INCOMPLETE')
    expect(judge([0, 0, 0, 0], {}, 'backend')).toBe('FAIL')
    expect(judge([0, 0, 0, Number.NaN], {}, 'backend')).toBe('INCOMPLETE')
    expect(() => judge([1, 1, 1, 1], { floors, windowMs: 1 })).toThrow('Incompatible calibration')
    census.workspaces++
    expect(() => judge([0, 0, 0, 0])).toThrow(/calibration/)
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
})
