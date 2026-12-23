import { expect, it } from 'vitest'
import { createIdleTrimPolicy } from './idle-malloc-trim'

it('trims once per quiet spell that follows real work, never while the loop is busy', () => {
  const policy = createIdleTrimPolicy()
  const windows: [loopUtilization: number, cpuMs: number][] = [
    [0.5, 30_000],
    [0.02, 1_000],
    [0.02, 15_000],
    [0.02, 1_000],
    [0.02, 1_000],
    [0.02, 40_000],
    [0.5, 30_000],
    [0.02, 1_000],
    [0.02, 1_000],
    [0.02, 1_000]
  ]
  expect(windows.map(([loop, cpu]) => policy(loop, cpu))).toEqual([
    'watch',
    'watch',
    'trim',
    'rest',
    'rest',
    'watch',
    'watch',
    'watch',
    'trim',
    'rest'
  ])
})
