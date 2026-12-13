import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { describeCustomCron, scheduleRuleText } from './cloud-bot-schedule-rule'

const say = (cron: string) => scheduleRuleText(cron, translate, 'en-US')
const time = (clock: string) => expect.stringMatching(new RegExp(clock.replace(' ', '\\s?')))

describe('a schedule rule in words', () => {
  it('reads the common custom shapes as sentences', () => {
    expect(say('0 17 1,15 * *')).toEqual(time('Days 1 and 15 of each month at 5:00 PM'))
    expect(say('30 8 1 * *')).toEqual(time('Day 1 of each month at 8:30 AM'))
    expect(say('0 9 * * 1,3,5')).toEqual(time('Every Monday, Wednesday, and Friday at 9:00 AM'))
    expect(say('0 9,17 * * *')).toEqual(time('Every day at 9:00 AM and 5:00 PM'))
    expect(say('*/30 * * * *')).toBe('Every 30 minutes')
    expect(say('15 */6 * * *')).toBe('Every 6 hours at :15')
  })

  it('keeps the presets’ own words', () => {
    expect(say('0 9 * * 1-5')).toEqual(time('Weekdays at 9:00 AM'))
  })

  it('falls back to the cron when no sentence reads truer', () => {
    expect(say('0 9 * 3 *')).toBe('0 9 * 3 *')
    expect(say('5,10 9 * * *')).toBe('5,10 9 * * *')
    expect(say('0 9 1 * 1')).toBe('0 9 1 * 1')
    expect(describeCustomCron('not a rule', translate, 'en-US')).toBeNull()
  })
})
