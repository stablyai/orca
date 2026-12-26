import { describe, expect, it } from 'vitest'
import {
  getCalendarDayMeta,
  getLunarDateInfo,
  getMonthLunarSubtitle,
  getSolarTerm,
  getStatutoryHolidayBadge
} from './calendar-lunar-holidays'

describe('offline lunar calendar, solar terms, and 2025-2027 statutory holidays', () => {
  it('computes accurate lunar dates, GanZhi year, zodiac, and month subtitle', () => {
    expect(getLunarDateInfo(2025, 1, 29)).toMatchObject({
      lunarYear: 2025,
      lunarMonth: 1,
      lunarDay: 1,
      yearGanZhi: '乙巳',
      zodiac: '蛇',
      monthLabel: '正月',
      dayLabel: '初一'
    })
    expect(getLunarDateInfo(2026, 2, 17)).toMatchObject({
      lunarYear: 2026,
      lunarMonth: 1,
      lunarDay: 1,
      yearGanZhi: '丙午',
      zodiac: '马',
      monthLabel: '正月',
      dayLabel: '初一'
    })
    expect(getLunarDateInfo(2026, 12, 25)).toMatchObject({
      lunarYear: 2026,
      lunarMonth: 11,
      lunarDay: 17,
      monthLabel: '十一月',
      dayLabel: '十七'
    })
    expect(getMonthLunarSubtitle(2026, 11)).toBe('丙午马年 · 十一月')

    // Hong Kong Observatory boundary corrections for 1996 and 2060 lunar month lengths.
    expect(getLunarDateInfo(1996, 7, 15)).toMatchObject({
      lunarYear: 1996,
      lunarMonth: 5,
      lunarDay: 30,
      monthLabel: '五月',
      dayLabel: '三十'
    })
    expect(getLunarDateInfo(1996, 7, 16)).toMatchObject({
      lunarYear: 1996,
      lunarMonth: 6,
      lunarDay: 1,
      monthLabel: '六月',
      dayLabel: '初一'
    })
    expect(getLunarDateInfo(2060, 4, 30)).toMatchObject({
      lunarYear: 2060,
      lunarMonth: 4,
      lunarDay: 1,
      monthLabel: '四月',
      dayLabel: '初一'
    })
  })

  it('computes solar terms and traditional/solar festivals with proper label priority', () => {
    // 2026 Winter Solstice in Beijing Time (UTC+8) is 2026-12-22 04:50; Mangzhong is 2026-06-05 23:48.
    expect(getSolarTerm(2026, 12, 22)).toBe('冬至')
    expect(getSolarTerm(2026, 4, 5)).toBe('清明')
    expect(getSolarTerm(2026, 6, 5)).toBe('芒种')
    expect(getSolarTerm(2026, 6, 6)).toBeNull()

    const winterSolstice = getCalendarDayMeta('2026-12-22')
    expect(winterSolstice.cellLabel).toBe('冬至')
    expect(winterSolstice.cellLabelKind).toBe('term')
    expect(winterSolstice.fullLunarLabel).toBe('十一月十四 · 冬至')

    const christmas = getCalendarDayMeta('2026-12-25')
    expect(christmas.cellLabel).toBe('圣诞节')
    expect(christmas.cellLabelKind).toBe('festival')
    expect(christmas.fullLunarLabel).toBe('十一月十七 · 圣诞节')

    const lunarNewYearEve2026 = getCalendarDayMeta('2026-02-16')
    expect(lunarNewYearEve2026.festival).toBe('除夕')
    expect(lunarNewYearEve2026.cellLabelKind).toBe('festival')
  })

  it('resolves built-in 2025-2027 China statutory rest and adjusted workday badges', () => {
    expect(getStatutoryHolidayBadge('2025-01-26')).toBe('work')
    expect(getStatutoryHolidayBadge('2025-10-01')).toBe('rest')
    expect(getStatutoryHolidayBadge('2026-02-17')).toBe('rest')
    expect(getStatutoryHolidayBadge('2026-02-28')).toBe('work')
    expect(getStatutoryHolidayBadge('2027-01-01')).toBe('rest')
    expect(getStatutoryHolidayBadge('2027-01-31')).toBe('work')
    expect(getStatutoryHolidayBadge('2027-02-12')).toBe('rest')
    expect(getStatutoryHolidayBadge('2027-02-13')).toBe('rest')
    expect(getStatutoryHolidayBadge('2027-02-14')).toBe('work')
    expect(getStatutoryHolidayBadge('2027-06-09')).toBe('rest')
    expect(getStatutoryHolidayBadge('2027-06-10')).toBeNull()
    expect(getStatutoryHolidayBadge('2027-06-11')).toBeNull()
    expect(getStatutoryHolidayBadge('2027-04-25')).toBeNull()
    expect(getStatutoryHolidayBadge('2027-06-12')).toBeNull()
    expect(getStatutoryHolidayBadge('2026-12-25')).toBeNull()
  })
})
