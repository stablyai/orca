import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  getLatestAutomationOccurrence,
  updatedAutomationSchedule
} from './automation-schedule-operations'

const DAY = 24 * 60 * 60 * 1000

describe('updatedAutomationSchedule', () => {
  const dtstart = Date.UTC(2026, 5, 1, 9)
  const paused: Automation = {
    id: 'a1',
    name: 'Daily',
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
    rrule: 'FREQ=DAILY',
    dtstart,
    timezone: 'UTC',
    timezoneExplicit: true,
    enabled: false,
    nextRunAt: dtstart + DAY,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: dtstart,
    updatedAt: dtstart
  }

  // Paused automations never advance nextRunAt, so a resume kept a past slot and the next tick ran it.
  it('resumes a paused recurring automation at its next future occurrence', () => {
    const resumeAt = dtstart + 2 * DAY + 60 * 60 * 1000

    const { nextRunAt } = updatedAutomationSchedule(paused, { enabled: true }, 'desktop', resumeAt)

    expect(nextRunAt).toBe(dtstart + 3 * DAY)
  })

  it('retains a timed pause through schedule edits and excludes occurrences before the deadline', () => {
    const pauseUntil = dtstart + 3 * DAY
    const automation = { ...paused, enabled: true }
    const schedule = updatedAutomationSchedule(automation, { pauseUntil }, 'runtime', dtstart)
    const restored = { ...automation, ...schedule }

    expect(schedule.nextRunAt).toBe(pauseUntil)
    expect(getLatestAutomationOccurrence(restored, 'runtime', pauseUntil - 1)).toBeNull()
    expect(getLatestAutomationOccurrence(restored, 'runtime', pauseUntil)).toBe(pauseUntil)
    expect(
      updatedAutomationSchedule(
        restored,
        { rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0' },
        'runtime',
        dtstart
      ).nextRunAt
    ).toBe(pauseUntil + 60 * 60 * 1000)
    expect(
      updatedAutomationSchedule(restored, { pauseUntil: null }, 'runtime', dtstart).nextRunAt
    ).toBe(dtstart + DAY)
  })

  // Older parsers compare uppercase keywords, so a lowercase rule stored as typed reads as invalid there.
  it('stores an edited RRULE uppercase', () => {
    const { rrule } = updatedAutomationSchedule(
      paused,
      { rrule: 'freq=weekly;byday=mo,fr;byhour=9;byminute=0' },
      'desktop'
    )

    expect(rrule).toBe('FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0')
  })
})
