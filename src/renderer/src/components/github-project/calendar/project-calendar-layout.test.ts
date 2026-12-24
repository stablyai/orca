import { expect, it } from 'vitest'
import { layoutCalendarWeeks } from './project-calendar-layout'

it('keeps every covered day reachable when a span crosses a full track and a week boundary', () => {
  const firstMonday = Date.UTC(2024, 1, 26)
  const weeks = layoutCalendarWeeks(
    [
      { id: 'release', startMs: Date.UTC(2024, 1, 29), endMs: Date.UTC(2024, 2, 5) },
      { id: 'review', startMs: Date.UTC(2024, 2, 1), endMs: Date.UTC(2024, 2, 6) },
      { id: 'planning', startMs: Date.UTC(2024, 1, 29), endMs: Date.UTC(2024, 2, 1) },
      { id: 'ongoing', startMs: Date.UTC(2010, 0, 1), endMs: Date.UTC(2030, 0, 1) },
      { id: 'past', startMs: Date.UTC(2024, 1, 25), endMs: firstMonday }
    ],
    { firstMonday, endMs: Date.UTC(2024, 2, 11), trackLimit: 2 }
  )

  expect(
    weeks.map(({ segments }) =>
      segments.map(({ item, column, days, track }) => [item.id, column, days, track])
    )
  ).toEqual([
    [
      ['ongoing', 0, 7, 0],
      ['release', 3, 4, 1]
    ],
    [
      ['ongoing', 0, 7, 0],
      ['review', 0, 2, 1]
    ]
  ])
  expect(weeks.map(({ overflow }) => overflow.map((day) => day.map((item) => item.id)))).toEqual([
    [[], [], [], ['planning'], ['review'], ['review'], ['review']],
    [['release'], [], [], [], [], [], []]
  ])
})
