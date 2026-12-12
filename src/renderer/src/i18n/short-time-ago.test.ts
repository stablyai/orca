import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatUiShortTimeAgo } from './short-time-ago'

const now = 1_800_000_000_000
const ages = [
  0,
  59_999,
  60_000,
  59 * 60_000,
  60 * 60_000,
  23 * 3_600_000,
  24 * 3_600_000,
  400 * 86_400_000
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe('formatUiShortTimeAgo', () => {
  it('keeps the compact English labels', () => {
    expect(ages.map((age) => formatUiShortTimeAgo(now - age, 'en', now))).toEqual([
      'now',
      'now',
      '1m',
      '59m',
      '1h',
      '23h',
      '1d',
      '400d'
    ])
  })

  it('localizes the labels in the UI language', () => {
    expect(formatUiShortTimeAgo(now, 'fr', now)).toBe('maintenant')
    expect(formatUiShortTimeAgo(now - 5 * 60_000, 'zh-CN', now)).toBe('5分钟')
  })

  it('reuses cached formatters across rows', () => {
    formatUiShortTimeAgo(now - 1_000, 'de', now)
    formatUiShortTimeAgo(now - 5 * 60_000, 'de', now)
    const relative = vi.spyOn(Intl, 'RelativeTimeFormat')
    const number = vi.spyOn(Intl, 'NumberFormat')
    for (let row = 0; row < 200; row++) {
      formatUiShortTimeAgo(now - (row % 2 === 0 ? 1_000 : 5 * 60_000), 'de', now)
    }
    expect(relative).not.toHaveBeenCalled()
    expect(number).not.toHaveBeenCalled()
  })
})
