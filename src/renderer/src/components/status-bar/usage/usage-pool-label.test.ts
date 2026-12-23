import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { RateLimitBucket } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatPoolWindowLabel } from './usage-pool-label'

const NOW = 1_765_000_000_000

function pool(resetsAt: number | null, usedPercent = 90): RateLimitBucket {
  return {
    name: 'Gemini 5h',
    group: 'Gemini',
    usedPercent,
    windowMinutes: 300,
    resetsAt,
    resetDescription: null
  }
}

describe('formatPoolWindowLabel', () => {
  it('adds the countdown once a pool is in warning', () => {
    expect(formatPoolWindowLabel(pool(NOW + 47 * 60_000), translate, NOW)).toBe('5h (47m)')
    expect(formatPoolWindowLabel(pool(0), translate, NOW)).toBe('5h (now)')
  })

  it('keeps a healthy pool to its name', () => {
    expect(formatPoolWindowLabel(pool(NOW + 47 * 60_000, 10), translate, NOW)).toBe('5h')
  })

  it.each([null, Number.NaN, Infinity, 8.64e15 + 1])(
    'omits the countdown for reset %s',
    (resetsAt) => {
      expect(formatPoolWindowLabel(pool(resetsAt), translate, NOW)).toBe('5h')
    }
  )
})
