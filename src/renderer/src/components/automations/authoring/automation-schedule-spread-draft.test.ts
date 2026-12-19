import { describe, expect, it } from 'vitest'
import { makeAutomation } from '../automations-page-fixtures'
import { buildAutomationEditDraft } from './automation-edit-draft'
import { draftEdits } from './automation-draft-model'

describe('schedule spread in the automation editor draft', () => {
  it('loads the saved opt-out, defaulting to spread when absent', () => {
    expect(
      buildAutomationEditDraft(makeAutomation({ skipScheduleSpread: true })).skipScheduleSpread
    ).toBe(true)
    expect(buildAutomationEditDraft(makeAutomation()).skipScheduleSpread).toBe(false)
  })

  it('counts toggling it as an edit, so the save sends it', () => {
    const opened = buildAutomationEditDraft(makeAutomation())
    const toggled = { ...opened, skipScheduleSpread: true }
    expect(draftEdits(toggled, opened).edited('skipScheduleSpread')).toBe(true)
    expect(draftEdits(opened, opened).edited('skipScheduleSpread')).toBe(false)
  })
})
