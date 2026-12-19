import { describe, expect, it } from 'vitest'
import { automationDraftPatch, newAutomationDraft } from './automation-draft'
import { automationSchema, type MobileAutomation } from './automation-reply-schema'

const saved: MobileAutomation = {
  id: 'a1',
  name: 'Hourly',
  prompt: 'Run.',
  agentId: 'claude',
  projectId: 'p1',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  enabled: true,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY;BYMINUTE=0',
  dtstart: 0,
  nextRunAt: 0,
  baseBranch: null,
  reuseSession: false,
  precheck: null,
  missedRunGraceMinutes: 720,
  skipScheduleSpread: true
}

describe('mobile schedule spread draft', () => {
  it('loads the saved opt-out and patches only its toggle', () => {
    const draft = newAutomationDraft(saved)
    expect(draft.skipScheduleSpread).toBe(true)
    expect(automationDraftPatch({ ...draft, skipScheduleSpread: false }, draft)).toEqual({
      skipScheduleSpread: false
    })
    expect(automationDraftPatch(draft, draft)).toEqual({})
  })

  it('defaults to spread when the host sends no opt-out', () => {
    expect(newAutomationDraft({ ...saved, skipScheduleSpread: undefined }).skipScheduleSpread).toBe(
      false
    )
  })

  it('keeps the opt-out through the reply schema', () => {
    expect(automationSchema.parse(saved).skipScheduleSpread).toBe(true)
    expect(
      automationSchema.parse({ ...saved, skipScheduleSpread: undefined }).skipScheduleSpread
    ).toBe(undefined)
  })
})
