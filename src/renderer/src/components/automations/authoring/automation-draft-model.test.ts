import { describe, expect, it } from 'vitest'
import type { AutomationDraft } from './AutomationEditorDialog'
import { buildDraftPrecheck } from './automation-draft-model'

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
