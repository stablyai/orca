import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import { formatAutomationShow } from './automation-format'
import { getSkipScheduleSpreadFlag } from './automation-handler-flags'

describe('automations --skip-schedule-spread', () => {
  it('reads opt-out, opt-back-in, and absence', () => {
    expect(getSkipScheduleSpreadFlag(new Map([['skip-schedule-spread', true]]))).toBe(true)
    expect(getSkipScheduleSpreadFlag(new Map([['spread-schedule', true]]))).toBe(false)
    expect(getSkipScheduleSpreadFlag(new Map())).toBeUndefined()
  })

  it('refuses both switches and a value', () => {
    expect(() =>
      getSkipScheduleSpreadFlag(
        new Map([
          ['skip-schedule-spread', true],
          ['spread-schedule', true]
        ])
      )
    ).toThrow('Use either --skip-schedule-spread or --spread-schedule, not both.')
    expect(() => getSkipScheduleSpreadFlag(new Map([['skip-schedule-spread', 'true']]))).toThrow(
      '--skip-schedule-spread does not take a value'
    )
  })

  it('shows the saved choice, defaulting to false when absent', () => {
    const base = {
      id: 'a1',
      name: 'Hourly',
      prompt: 'Run.',
      precheck: null,
      agentId: 'claude',
      projectId: '',
      executionTargetType: 'local',
      executionTargetId: 'local',
      schedulerOwner: 'local_host_service',
      workspaceMode: 'new_per_run',
      workspaceId: null,
      baseBranch: null,
      reuseSession: false,
      timezone: 'UTC',
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      dtstart: 0,
      enabled: true,
      nextRunAt: 0,
      missedRunPolicy: 'run_once_within_grace',
      missedRunGraceMinutes: 720,
      createdAt: 0,
      updatedAt: 0
    } satisfies Automation
    expect(formatAutomationShow({ automation: base })).toContain('skipScheduleSpread: false')
    expect(formatAutomationShow({ automation: { ...base, skipScheduleSpread: true } })).toContain(
      'skipScheduleSpread: true'
    )
  })
})
