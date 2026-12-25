import { expect, it } from 'vitest'
import { createIdleTrimPolicy } from './idle-malloc-trim'

const MINUTE = 60_000

it('trims only after two fresh quiet minutes that follow real work', () => {
  const { next, trimmed } = createIdleTrimPolicy()
  const quiet = { ms: MINUTE, loopUtilization: 0.02, cpuMs: 1_000 }
  const busy = { ms: MINUTE, loopUtilization: 0.5, cpuMs: 30_000 }

  expect([busy, quiet, busy, quiet, quiet].map(next)).toEqual([
    'watch',
    'watch',
    'watch',
    'watch',
    'trim'
  ])
  // Skipped, so still owed.
  expect(next(quiet)).toBe('trim')
  trimmed()
  expect([quiet, quiet, quiet].map(next)).toEqual(['rest', 'rest', 'rest'])

  const longWithBusyEnd = { ms: 15 * MINUTE, loopUtilization: 0.07, cpuMs: 60_000 }
  expect([longWithBusyEnd, quiet, quiet].map(next)).toEqual(['watch', 'watch', 'trim'])
})
