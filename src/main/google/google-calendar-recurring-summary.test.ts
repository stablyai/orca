import { describe, expect, it } from 'vitest'
import { EventSchema, eventSummary } from './google-calendar-read'

const summarize = (event: Record<string, unknown>) =>
  eventSummary(
    'primary',
    EventSchema.parse({
      start: { dateTime: '2026-12-10T15:00:00Z' },
      end: { dateTime: '2026-12-10T16:00:00Z' },
      ...event
    })
  )

describe('eventSummary recurring', () => {
  it('marks a series parent with recurrence rules as recurring', () => {
    expect(summarize({ id: 'abc', recurrence: ['RRULE:FREQ=WEEKLY'] }).recurring).toBe(true)
  })

  it('marks an occurrence of a series as recurring', () => {
    expect(summarize({ id: 'abc_20261210T150000Z', recurringEventId: 'abc' }).recurring).toBe(true)
  })

  it('leaves a one-time event non-recurring', () => {
    expect(summarize({ id: 'once' }).recurring).toBe(false)
  })
})
