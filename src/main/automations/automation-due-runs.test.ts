import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import {
  automationScheduleSpreadMs,
  MAX_SCHEDULE_SPREAD_MS
} from '../../shared/automations/scheduling/automation-schedule-spread'
import { automationIsDue } from './automation-due-runs'

const HOUR_START = Date.UTC(2026, 11, 2, 15, 0, 0)

function hourly(id: string) {
  return {
    id,
    rrule: 'FREQ=HOURLY;BYMINUTE=0',
    dtstart: Date.UTC(2026, 0, 1),
    timezone: 'UTC',
    nextRunAt: HOUR_START,
    createdAt: Date.UTC(2026, 0, 1)
  }
}

describe('scheduled run spread', () => {
  it('gives an automation the same offset every time', () => {
    const first = automationScheduleSpreadMs(hourly('auto-a'), HOUR_START)
    expect(automationScheduleSpreadMs(hourly('auto-a'), HOUR_START)).toBe(first)
    expect(automationScheduleSpreadMs(hourly('auto-a'), HOUR_START + 3_600_000)).toBe(first)
  })

  it('spreads many automations across the whole window', () => {
    const offsets = Array.from({ length: 3000 }, () =>
      automationScheduleSpreadMs(hourly(randomUUID()), HOUR_START)
    )
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...offsets)).toBeLessThan(MAX_SCHEDULE_SPREAD_MS)
    for (const minute of [0, 1, 2]) {
      const inMinute = offsets.filter((offset) => Math.floor(offset / 60_000) === minute)
      expect(inMinute.length).toBeGreaterThan(800)
    }
  })

  it('keeps a frequent cron within a quarter of its gap', () => {
    for (let index = 0; index < 200; index += 1) {
      const everyMinute = { ...hourly(`auto-${index}`), rrule: '* * * * *' }
      expect(automationScheduleSpreadMs(everyMinute, HOUR_START)).toBeLessThan(15_000)
    }
  })
})

describe('automationIsDue', () => {
  it('starts a scheduled run only once its spread has passed', () => {
    const automation = hourly('auto-a')
    const spread = automationScheduleSpreadMs(automation, HOUR_START)
    expect(spread).toBeGreaterThan(0)
    expect(automationIsDue(automation, HOUR_START + spread - 1)).toBe(false)
    expect(automationIsDue(automation, HOUR_START + spread)).toBe(true)
  })

  it('starts a one-time wait exactly at the time its owner named', () => {
    const wait = {
      ...hourly('auto-a'),
      ...EVENT_ONLY_SCHEDULE,
      nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
      once: { by: HOUR_START }
    }
    expect(automationIsDue(wait, HOUR_START - 1)).toBe(false)
    expect(automationIsDue(wait, HOUR_START)).toBe(true)
  })
})
