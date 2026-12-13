import { describe, expect, it } from 'vitest'
import { ScheduleResponse } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import { CLOUD_BOTS_SCHEDULE_WIRE_FIXTURES } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire-fixtures'
import {
  cronOfDraft,
  draftOfSchedule,
  emptyScheduleDraft,
  formatScheduleTime,
  scheduleDraftChanges,
  zoneAbbreviation
} from './cloud-bot-schedule-draft'

const saved = {
  ...ScheduleResponse.parse(CLOUD_BOTS_SCHEDULE_WIRE_FIXTURES.ScheduleResponse?.[0]).schedule,
  name: 'Weekly triage',
  prompt: 'Triage new issues.',
  cron: '0 9 * * 1',
  timezone: 'America/New_York',
  conversationMode: 'new' as const
}

describe('cloud bot schedule draft', () => {
  it('builds the cron each preset means', () => {
    const draft = emptyScheduleDraft('UTC')
    expect(cronOfDraft(draft)).toBe('0 9 * * 1')
    expect(cronOfDraft({ ...draft, preset: 'weekdays', time: '08:30' })).toBe('30 8 * * 1-5')
    expect(cronOfDraft({ ...draft, preset: 'hourly', time: '09:15' })).toBe('15 * * * *')
    expect(cronOfDraft({ ...draft, preset: 'custom', customCron: ' */30 * * * * ' })).toBe(
      '*/30 * * * *'
    )
  })

  it('reopens a saved rule on its preset, and an unnamed one as custom cron', () => {
    expect(draftOfSchedule(saved)).toMatchObject({
      preset: 'weekly',
      time: '09:00',
      dayOfWeek: '1'
    })
    expect(draftOfSchedule({ ...saved, cron: '0 9 1,15 * *' })).toMatchObject({
      preset: 'custom',
      customCron: '0 9 1,15 * *'
    })
  })

  it('sends only the fields that changed', () => {
    const draft = draftOfSchedule(saved)
    expect(scheduleDraftChanges(saved, draft)).toEqual({})
    expect(
      scheduleDraftChanges(saved, { ...draft, time: '10:00', timezone: 'Asia/Tokyo' })
    ).toEqual({ cron: '0 10 * * 1', timezone: 'Asia/Tokyo' })
  })

  it('reads weekly 9:00 New York runs as 9:00 on both sides of the March DST change', () => {
    // The server's next runs for `0 9 * * 1` in America/New_York around 2026-03-08 (DST starts).
    const beforeDst = Date.UTC(2026, 2, 2, 14, 0) // Mon Mar 2, 09:00 EST (UTC-5)
    const afterDst = Date.UTC(2026, 2, 9, 13, 0) // Mon Mar 9, 09:00 EDT (UTC-4)
    const zone = 'America/New_York'
    expect(formatScheduleTime(beforeDst, 'en-US', zone)).toBe('Mon, Mar 2, 9:00 AM')
    expect(formatScheduleTime(afterDst, 'en-US', zone)).toBe('Mon, Mar 9, 9:00 AM')
    expect(zoneAbbreviation(beforeDst, 'en-US', zone)).toBe('EST')
    expect(zoneAbbreviation(afterDst, 'en-US', zone)).toBe('EDT')
    // A reader in London sees the hour move, since London changes on a different date.
    expect(formatScheduleTime(afterDst, 'en-GB', 'Europe/London')).toBe('Mon 9 Mar, 13:00')
  })
})
