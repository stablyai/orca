import { expect, it } from 'vitest'
import {
  knowledgeCalendarDay,
  knowledgeDateInterval,
  knowledgeTimeBounds
} from '../../../shared/knowledge/knowledge-temporal'

it('preserves authored date precision and rejects rollover dates or timezone guesses', () => {
  expect(knowledgeDateInterval('2024-02-29')).toEqual({ start: 1709164800000, end: 1709251199999 })
  expect(knowledgeDateInterval('2024-02-29T23:59:59-08:00')).toEqual({
    start: 1709279999000,
    end: 1709279999000
  })
  expect(knowledgeTimeBounds({ since: '2024-02-29T12:00:00Z', until: '2024-02-29' })).toEqual({
    start: 1709208000000,
    end: 1709251199999
  })
  for (const invalid of [
    '2026-02-29',
    '2026-04-31',
    '2026-01-01T24:00:00Z',
    '2026-01-01T00:00:00',
    '2026-01-01T00:00:00+24:00',
    'March 8, 2026',
    '2026-03'
  ]) {
    expect(() => knowledgeDateInterval(invalid)).toThrow('real YYYY-MM-DD')
  }
  expect(() => knowledgeTimeBounds({ since: '2026-03-09', until: '2026-03-08' })).toThrow('since')
  expect(knowledgeCalendarDay('2026-03-09T06:30:00Z', 'America/Los_Angeles')).toBe('2026-03-08')
  expect(knowledgeCalendarDay('2026-03-08', 'America/Los_Angeles')).toBe('2026-03-08')
  expect(() => knowledgeCalendarDay('2026-03-08', 'not/a/zone')).toThrow()
})
