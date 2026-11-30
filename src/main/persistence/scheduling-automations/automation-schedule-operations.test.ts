import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { updatedAutomationSchedule } from './automation-schedule-operations'

const DAY = 24 * 60 * 60 * 1000

describe('updatedAutomationSchedule', () => {
  // Paused automations never advance nextRunAt, so a resume kept a past slot and the next tick ran it.
  it('resumes a paused recurring automation at its next future occurrence', () => {
    const dtstart = Date.UTC(2026, 5, 1, 9)
    const paused = {
      rrule: 'FREQ=DAILY',
      dtstart,
      timezone: 'UTC',
      timezoneExplicit: true,
      enabled: false,
      nextRunAt: dtstart + DAY
    } as Automation
    const resumeAt = dtstart + 2 * DAY + 60 * 60 * 1000

    const { nextRunAt } = updatedAutomationSchedule(paused, { enabled: true }, 'desktop', resumeAt)

    expect(nextRunAt).toBe(dtstart + 3 * DAY)
  })
})
