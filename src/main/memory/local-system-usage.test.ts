import { expect, it } from 'vitest'
import { systemCpuPercent } from './local-system-usage'

it('weights CPU time across cores and counts Windows interrupt time only once', () => {
  const before = [
    { user: 400, nice: 10, sys: 80, idle: 10, irq: 5 },
    { user: 600, nice: 30, sys: 20, idle: 50, irq: 10 }
  ]
  const after = [
    { ...before[0], user: 440, sys: 110, irq: 15, idle: 40 },
    { ...before[1], idle: 150 }
  ]
  expect(systemCpuPercent(before, after, 'win32')).toBe(35)
  expect(systemCpuPercent(before, after, 'linux')).toBeCloseTo(38.095)
  expect(systemCpuPercent(before, before, 'darwin')).toBeNull()
  expect(systemCpuPercent(before, after.slice(1), 'darwin')).toBeNull()
  expect(systemCpuPercent(before, [after[0], { ...after[1], sys: 0 }], 'linux')).toBeNull()
})
