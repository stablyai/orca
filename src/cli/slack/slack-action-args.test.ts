import { describe, expect, it } from 'vitest'
import { scheduledFor } from './slack-action-args'

describe('scheduledFor', () => {
  it('refuses a day its month does not have', () => {
    expect(() => scheduledFor('2027-11-31T09:00Z', Date.UTC(2027, 10, 1))).toThrow(/--at takes/)
  })

  it('takes a while in minutes across the whole 120-day window', () => {
    const now = Date.UTC(2026, 0, 1)
    expect(scheduledFor('+10080m', now)).toEqual(scheduledFor('+7d', now))
    expect(scheduledFor('+172800m', now)).toEqual(scheduledFor('+120d', now))
    expect(() => scheduledFor('+172801m', now)).toThrow(/120 days/)
    expect(() => scheduledFor(`+${'9'.repeat(400)}m`, now)).toThrow(/--at takes/)
  })
})
