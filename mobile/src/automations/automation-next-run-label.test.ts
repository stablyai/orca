import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../src/shared/automation-event-triggers'
import {
  automationNextRunShortLabel,
  automationNextRunWhen,
  automationShortDate
} from './automation-next-run-label'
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

describe('the short next run of a row whose group already says it is upcoming', () => {
  const now = new Date(2026, 11, 10, 12).getTime()
  const at = (date: Date) => ({ ...unscheduled, once: { by: date.getTime() } })

  it('names the day and time without "Next run"', () => {
    expect(automationNextRunWhen(at(new Date(2026, 11, 10, 23, 51)), t, 'en-US', now)).toBe(
      'automations.mobile.whenToday {"time":"11:51 PM"}'
    )
    expect(automationNextRunWhen(at(new Date(2026, 11, 11, 0, 9)), t, 'en-US', now)).toBe(
      'automations.mobile.whenTomorrow {"time":"12:09 AM"}'
    )
    expect(automationNextRunWhen(at(new Date(2026, 11, 14, 8, 50)), t, 'en-US', now)).toBe(
      'automations.mobile.whenWeekday {"day":"Monday","time":"8:50 AM"}'
    )
  })

  it('drops the year only when it is this year', () => {
    expect(automationShortDate(new Date(2026, 11, 24, 9).getTime(), 'en-US', now)).toBe(
      'Dec 24, 9:00 AM'
    )
    expect(automationShortDate(new Date(2027, 0, 4, 9).getTime(), 'en-US', now)).toBe(
      'Jan 4, 2027, 9:00 AM'
    )
  })
})
