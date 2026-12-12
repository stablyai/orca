import { describe, expect, it } from 'vitest'
import { automationDraftPatch, newAutomationDraft } from './automation-draft'

describe('automation edit timezone patch', () => {
  const saved = { ...newAutomationDraft(), name: 'Daily', timezone: 'America/New_York' }

  it('leaves the stored zone alone when the edit keeps it', () => {
    const patch = automationDraftPatch({ ...saved, name: 'Nightly' }, saved)
    expect(patch).toEqual({ name: 'Nightly' })
  })

  it('marks a newly chosen zone as explicit so the host replaces the stored one', () => {
    const patch = automationDraftPatch({ ...saved, timezone: 'Europe/Paris' }, saved)
    expect(patch).toEqual({ timezone: 'Europe/Paris', timezoneExplicit: true })
  })
})
