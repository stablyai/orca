import { describe, expect, it } from 'vitest'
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
  it('reads the run history at most once per window and reads false while it is unreadable', () => {
    let at = 1_000
    let reads = 0
    let runs: ScheduledAutomationRunSummary[] | undefined
    const isSuperseded = createSupersededRunCheck(
      () => {
        reads += 1
        return runs
      },
      5_000,
      () => at
    )
    expect(isSuperseded('s1', 150)).toBe(false)
    runs = [
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' })
    ]
    // An unreadable history is not kept: the next call reads again.
    expect(isSuperseded('s1', 150)).toBe(true)
    expect(isSuperseded('s1', 201)).toBe(false)
    expect(isSuperseded('s1', undefined)).toBe(false)
    expect(isSuperseded('s2', 150)).toBe(false)
    expect(reads).toBe(2)
    runs = []
    at += 4_999
    expect(isSuperseded('s1', 150)).toBe(true)
    expect(reads).toBe(2)
    at += 1
    expect(isSuperseded('s1', 150)).toBe(false)
    expect(reads).toBe(3)
    runs = [
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' })
    ]
    expect(isSuperseded('s1', 150, 'refresh')).toBe(true)
    expect(isSuperseded('s1', 150)).toBe(true)
    expect(reads).toBe(4)
  })
})
