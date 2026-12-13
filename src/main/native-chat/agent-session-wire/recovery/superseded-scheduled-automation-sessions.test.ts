import { describe, expect, it, vi } from 'vitest'
import {
  scheduledReplacementTimes,
  createSupersededRunCheck,
  type ScheduledAutomationRunSummary
} from './superseded-scheduled-automation-sessions'

function run(
  overrides: Partial<ScheduledAutomationRunSummary> & { automationId: string; createdAt: number }
): ScheduledAutomationRunSummary {
  return {
    trigger: 'scheduled',
    status: 'completed',
    chatSessionId: `session-${overrides.automationId}-${overrides.createdAt}`,
    ...overrides
  }
}

describe('scheduledReplacementTimes', () => {
  it('marks older scheduled run sessions superseded only when a newer scheduled run completed', () => {
    const superseded = scheduledReplacementTimes([
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' }),
      run({
        automationId: 'a1',
        createdAt: 300,
        chatSessionId: 's3',
        status: 'dispatch_failed',
        notStarted: true
      })
    ])
    expect([...superseded]).toEqual([['s1', 200]])
  })

  it('keeps the previous chat eligible while startup is unconfirmed or fails', () => {
    const previous = run({ automationId: 'a1', createdAt: 100, chatSessionId: 'waiting' })
    for (const status of ['dispatching', 'dispatched', 'dispatch_failed'] as const) {
      const next = run({ automationId: 'a1', createdAt: 200, status })
      expect(scheduledReplacementTimes([previous, next]).has('waiting')).toBe(false)
    }
  })

  it('keeps a chat reused after a completed replacement, regardless of history order', () => {
    const runs = [
      run({ automationId: 'a1', createdAt: 300, chatSessionId: 'a', status: 'dispatched' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 'b' }),
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 'a' })
    ]
    expect([...scheduledReplacementTimes(runs)]).toEqual([])
  })

  it('protects sessions reused by manual/event triggers or matching the latest completed run', () => {
    const superseded = scheduledReplacementTimes([
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 'shared' }),
      run({ automationId: 'a1', createdAt: 150, chatSessionId: 'manual-kept', trigger: 'manual' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 'shared' }),
      run({ automationId: 'a2', createdAt: 100, chatSessionId: 'manual-kept' }),
      run({ automationId: 'a2', createdAt: 200, chatSessionId: 'a2-latest' })
    ])
    expect([...superseded]).toEqual([])
  })
})

describe('createSupersededRunCheck', () => {
  it('scans unchanged history only once across ten-second sweeps', () => {
    const runs = [
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' })
    ]
    const scans = vi.spyOn(runs, Symbol.iterator)
    vi.useFakeTimers()
    try {
      const isSuperseded = createSupersededRunCheck(() => runs)
      expect(isSuperseded('s1', 150)).toBe(true)
      vi.advanceTimersByTime(10_000)
      expect(isSuperseded('s1', 201)).toBe(false)
      expect(isSuperseded('s2', 150)).toBe(false)
      expect(scans).toHaveBeenCalledTimes(1)

      expect(isSuperseded('s1', 150, 'refresh')).toBe(true)
      expect(isSuperseded('s1', 150)).toBe(true)
      expect(scans).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sees same-length changes immediately and ignores unavailable history', () => {
    let runs: ScheduledAutomationRunSummary[] | undefined
    const isSuperseded = createSupersededRunCheck(() => runs)
    expect(isSuperseded('s1', 150)).toBe(false)
    const first = run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' })
    const next = run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' })
    runs = [first, { ...next, status: 'dispatched' }]
    expect(isSuperseded('s1', 150)).toBe(false)
    runs = [first, next]
    expect(isSuperseded('s1', 150)).toBe(true)
    expect(isSuperseded('s1', undefined)).toBe(false)
    runs = undefined
    expect(isSuperseded('s1', 150)).toBe(false)
    runs = [first, { ...next, chatSessionId: 's1' }]
    expect(isSuperseded('s1', 150)).toBe(false)
  })
})
