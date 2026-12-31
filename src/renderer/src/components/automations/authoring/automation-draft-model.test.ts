import { describe, expect, it } from 'vitest'
import type { AutomationDraft } from './AutomationEditorDialog'
import { buildDraftPrecheck, draftEdits } from './automation-draft-model'

const draftAtOpen: AutomationDraft = {
  name: 'Nightly checks',
  prompt: 'Run checks',
  agentId: 'claude',
  extraAgentArgs: '',
  bot: null,
  projectId: 'repo-1',
  workspaceMode: 'existing',
  workspaceId: '',
  baseBranch: 'main',
  precheckCommand: 'npm test',
  precheckTimeoutSeconds: '60',
  preset: 'weekdays',
  time: '09:00',
  dayOfWeek: '1',
  customSchedule: '',
  savedSchedule: null,
  missedRunGraceMinutes: '720',
  scheduleWarning: null
}

describe('draftEdits', () => {
  it('ignores schedule fields the current preset does not use', () => {
    const retainedCustom = {
      ...draftAtOpen,
      name: 'Updated checks',
      customSchedule: '0 9 * * 1-5'
    }
    const result = draftEdits(retainedCustom, draftAtOpen)

    expect(result.edited('name')).toBe(true)
    expect(result.scheduleEdited).toBe(false)
    expect(draftEdits({ ...draftAtOpen, dayOfWeek: '5' }, draftAtOpen).scheduleEdited).toBe(false)
  })

  it('ignores the time parts a custom or hourly schedule does not use', () => {
    const custom: AutomationDraft = {
      ...draftAtOpen,
      preset: 'custom',
      customSchedule: '0 9 * * *'
    }
    expect(draftEdits({ ...custom, time: '11:00' }, custom).scheduleEdited).toBe(false)
    expect(draftEdits(custom, draftAtOpen).scheduleEdited).toBe(true)

    const hourly: AutomationDraft = { ...draftAtOpen, preset: 'hourly', time: '09:15' }
    expect(draftEdits({ ...hourly, time: '14:15' }, hourly).scheduleEdited).toBe(false)
    expect(draftEdits({ ...hourly, time: '09:45' }, hourly).scheduleEdited).toBe(true)
  })
})

describe('buildDraftPrecheck', () => {
  it('preserves a concurrently updated precheck command when only the timeout changed', () => {
    const draft: AutomationDraft = { ...draftAtOpen, precheckTimeoutSeconds: '120' }
    const current = { precheck: { command: 'npm run lint', timeoutSeconds: 60 } }

    expect(buildDraftPrecheck(draft, draftAtOpen, current)).toEqual({
      command: 'npm run lint',
      timeoutSeconds: 120
    })
  })
})
