import { describe, expect, it } from 'vitest'
import {
  nextAdaptiveReadBudget,
  reusesEvidence,
  ScheduledCleanupPacer,
  scheduledDelayAfterRun
} from './workspace-cleanup-run-schedule'

describe('workspace cleanup run schedule invariants', () => {
  it('reuses cached evidence on unattended triggers including settings, but reads fresh on user-asked runs', () => {
    expect(reusesEvidence('startup')).toBe(true)
    expect(reusesEvidence('hourly')).toBe(true)
    expect(reusesEvidence('settings')).toBe(true)
    expect(reusesEvidence('run-now')).toBe(false)
    expect(reusesEvidence('cli')).toBe(false)
  })

  it('halves read budget on slow or failed passes down to 20 and recovers on fast passes', () => {
    expect(nextAdaptiveReadBudget(100, 57_000, false)).toBe(50)
    expect(nextAdaptiveReadBudget(50, 45_000, false)).toBe(25)
    expect(nextAdaptiveReadBudget(25, 45_000, false)).toBe(20)
    expect(nextAdaptiveReadBudget(20, 45_000, false)).toBe(20)
    expect(nextAdaptiveReadBudget(20, 5_000, false)).toBe(40)
    expect(nextAdaptiveReadBudget(40, 5_000, true)).toBe(20)
  })

  it('overrides the 20m backlog floor with exponential hourly backoff after consecutive failures', () => {
    expect(scheduledDelayAfterRun(5_000, true, 0)).toBe(20 * 60 * 1000)
    expect(scheduledDelayAfterRun(5_000, true, 1)).toBe(60 * 60 * 1000)
    expect(scheduledDelayAfterRun(5_000, true, 2)).toBe(2 * 60 * 60 * 1000)
    expect(scheduledDelayAfterRun(5_000, true, 3)).toBe(4 * 60 * 60 * 1000)
    expect(scheduledDelayAfterRun(5_000, true, 4)).toBe(8 * 60 * 60 * 1000)
    expect(scheduledDelayAfterRun(5_000, true, 10)).toBe(8 * 60 * 60 * 1000)
  })

  it('keeps a restored read budget within the range a pass can use', () => {
    const restored = (saved: unknown) => {
      const pacer = new ScheduledCleanupPacer()
      pacer.restore(saved)
      return pacer.passOptions('hourly', 0).readBudget
    }
    expect([50, 0, 5_000, Number.NaN, 1.5, null].map(restored)).toEqual([
      50, 20, 100, 100, 100, 100
    ])
  })

  it('tracks failure backoff and budget recovery through ScheduledCleanupPacer', async () => {
    const pacer = new ScheduledCleanupPacer()
    expect(pacer.passOptions('settings', 1000)).toEqual({
      reuse: true,
      now: 1000,
      readBudget: 100
    })

    await pacer.measureRun(async () => ({ error: 'git timed out' }))
    expect(pacer.passOptions('hourly', 2000).readBudget).toBe(50)
    expect(pacer.nextDelayMs(1_000, true)).toBe(60 * 60 * 1000)

    await pacer.measureRun(async () => ({}))
    expect(pacer.passOptions('hourly', 3000).readBudget).toBe(100)
    expect(pacer.nextDelayMs(1_000, true)).toBe(20 * 60 * 1000)
  })
})
