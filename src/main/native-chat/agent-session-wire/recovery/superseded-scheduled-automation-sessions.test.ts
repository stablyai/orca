import { describe, expect, it } from 'vitest'
import {
  collectSupersededScheduledAutomationSessionIds,
  createSupersededRunCheck,
  type ScheduledAutomationRunSummary
} from './superseded-scheduled-automation-sessions'

function run(
  overrides: Partial<ScheduledAutomationRunSummary> & { automationId: string; createdAt: number }
): ScheduledAutomationRunSummary {
  return {
    trigger: 'scheduled',
    chatSessionId: `session-${overrides.automationId}-${overrides.createdAt}`,
    ...overrides
  }
}

describe('collectSupersededScheduledAutomationSessionIds', () => {
  it('marks older scheduled run sessions superseded only when a newer scheduled run started', () => {
    const superseded = collectSupersededScheduledAutomationSessionIds([
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' }),
      run({ automationId: 'a1', createdAt: 300, chatSessionId: 's3', notStarted: true })
    ])
    expect([...superseded]).toEqual(['s1'])
  })

  it('protects sessions reused by manual/event triggers or matching the latest started run', () => {
    const superseded = collectSupersededScheduledAutomationSessionIds([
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
    expect(isSuperseded('s1')).toBe(false)
    runs = [
      run({ automationId: 'a1', createdAt: 100, chatSessionId: 's1' }),
      run({ automationId: 'a1', createdAt: 200, chatSessionId: 's2' })
    ]
    // An unreadable history is not kept: the next call reads again.
    expect(isSuperseded('s1')).toBe(true)
    expect(isSuperseded('s2')).toBe(false)
    expect(reads).toBe(2)
    runs = []
    at += 4_999
    expect(isSuperseded('s1')).toBe(true)
    expect(reads).toBe(2)
    at += 1
    expect(isSuperseded('s1')).toBe(false)
    expect(reads).toBe(3)
  })
})
