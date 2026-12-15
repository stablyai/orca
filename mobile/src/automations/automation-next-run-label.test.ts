import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../src/shared/automation-event-triggers'
import { automationNextRunShortLabel } from './automation-next-run-label'
import { automationScheduleText } from './automation-schedule-label'

const t = (key: string, _fallback: string, options?: object) =>
  options ? `${key} ${JSON.stringify(options)}` : key

// The host stores a wait or an events-only automation with a schedule no Orca reaches.
const unscheduled = {
  ...EVENT_ONLY_SCHEDULE,
  nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
  enabled: true,
  timezone: 'Asia/Singapore'
}

describe('labels of an automation without a schedule', () => {
  const now = new Date(2026, 11, 10, 12).getTime()

  it('reads a wait by its deadline, never the never-reached schedule', () => {
    const wait = { ...unscheduled, once: { by: new Date(2026, 11, 14, 8, 50).getTime() } }
    expect(automationNextRunShortLabel(wait, t, 'en-GB', now)).toBe(
      'automations.mobile.nextRunWeekday {"day":"Monday","time":"8:50"}'
    )
    expect(automationScheduleText(wait, t, 'en-GB')).toBe('automations.mobile.once')
  })

  it('reads a bot wait without a deadline by the expiry its host runs it at', () => {
    const wait = {
      ...unscheduled,
      bot: { botId: 'b1' },
      once: {},
      createdAt: new Date(2026, 11, 4, 9, 30).getTime()
    }
    expect(automationNextRunShortLabel(wait, t, 'en-GB', now)).toBe(
      'automations.mobile.nextRunTomorrow {"time":"9:30"}'
    )
  })

  it('says an events-only automation runs on events', () => {
    expect(automationNextRunShortLabel(unscheduled, t, 'en-GB', now)).toBe(
      'automations.botEvents.nextRun'
    )
    expect(automationScheduleText(unscheduled, t, 'en-GB')).toBe('automations.botTarget.noSchedule')
  })
})
