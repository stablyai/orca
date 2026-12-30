import { describe, expect, it } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationDraft } from './AutomationEditorDialog'
import { buildDraftPrecheck, draftEdits } from './automation-draft-model'
import { buildAutomationEditDraft } from './automation-edit-draft'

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
  keepWorkersOpen: false,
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

describe('keepWorkersOpen draft mapping', () => {
  it('loads keepWorkersOpen from saved automations and tracks edits', () => {
    const saved: Automation = {
      id: 'auto-1',
      name: 'Nightly checks',
      prompt: 'Run checks',
      precheck: null,
      agentId: 'claude',
      projectId: 'repo-1',
      executionTargetType: 'local',
      executionTargetId: 'local',
      schedulerOwner: 'local_host_service',
      workspaceMode: 'existing',
      workspaceId: 'ws-1',
      baseBranch: null,
      reuseSession: false,
      keepWorkersOpen: true,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000,
      enabled: true,
      nextRunAt: 1_700_000_000_000,
      missedRunPolicy: 'run_once_within_grace',
      missedRunGraceMinutes: 720,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000
    }

    const opened = buildAutomationEditDraft(saved)
    expect(opened.keepWorkersOpen).toBe(true)
    expect(draftEdits(opened, opened).edited('keepWorkersOpen')).toBe(false)
    expect(
      draftEdits({ ...opened, keepWorkersOpen: false }, opened).edited('keepWorkersOpen')
    ).toBe(true)

    const legacy = buildAutomationEditDraft({ ...saved, keepWorkersOpen: undefined })
    expect(legacy.keepWorkersOpen).toBe(false)
  })
})
