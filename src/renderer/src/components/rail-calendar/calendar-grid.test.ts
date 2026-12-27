import { describe, expect, it } from 'vitest'
import {
  aggregateCalendarDaySummaries,
  buildCalendarMonthCells,
  shiftCalendarMonth
} from './calendar-grid'

describe('calendar grid and day summary aggregation', () => {
  it('shifts months cleanly across year boundaries', () => {
    expect(shiftCalendarMonth(2026, 11, 1)).toEqual({ year: 2027, monthIndex: 0 })
    expect(shiftCalendarMonth(2026, 0, -1)).toEqual({ year: 2025, monthIndex: 11 })
  })

  it('builds a 42-cell Monday-first grid with separated personal and bot counts', () => {
    const summaries = aggregateCalendarDaySummaries(
      [
        { date: '2026-12-25', completed: false },
        { date: '2026-12-25', completed: false },
        { date: '2026-12-25', completed: true }
      ],
      [
        { dateKey: '2026-12-25', kind: 'automation' },
        { dateKey: '2026-12-25', kind: 'bot-item' },
        { dateKey: '2026-12-26', kind: 'automation' }
      ]
    )

    const cells = buildCalendarMonthCells(2026, 11, '2026-12-25', '2026-12-25', summaries)
    expect(cells).toHaveLength(42)
    // 2026-12-01 is Tuesday, so Monday-first grid starts on 2026-11-30.
    expect(cells[0]?.dateKey).toBe('2026-11-30')
    expect(cells[0]?.inCurrentMonth).toBe(false)

    const dec25 = cells.find((cell) => cell.dateKey === '2026-12-25')
    expect(dec25).toMatchObject({
      inCurrentMonth: true,
      isToday: true,
      isSelected: true,
      personalOpenCount: 2,
      personalCompletedCount: 1,
      botScheduleCount: 1,
      botItemCount: 1,
      totalBotCount: 2
    })

    const dec26 = cells.find((cell) => cell.dateKey === '2026-12-26')
    expect(dec26).toMatchObject({
      personalOpenCount: 0,
      botScheduleCount: 1,
      totalBotCount: 1
    })
  })
})
