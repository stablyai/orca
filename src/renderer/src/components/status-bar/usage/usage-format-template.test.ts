import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageFormatValues,
  renderKimiBalanceTemplate,
  renderUsageFormatTemplate
} from './usage-format-template'

const NOW = Date.UTC(2026, 0, 2, 10, 0)
const OPTIONS = {
  display: 'used' as const,
  now: NOW,
  timeZone: 'UTC',
  locale: 'en-US',
  t: translate
}

function limits(resetsAt: number | null): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent: 14, windowMinutes: 300, resetsAt, resetDescription: null },
    weekly: null,
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
}

describe('buildUsageFormatValues reset placeholders', () => {
  it('formats a known reset as a countdown and a clock', () => {
    const values = buildUsageFormatValues(limits(NOW + 3.25 * 60 * 60_000), OPTIONS)
    expect(values['5h.reset']).toBe('3h 15m')
    expect(values['5h.resetAt']).toBe('13:15')
  })

  it('keeps epoch 0 as an expired reset', () => {
    const values = buildUsageFormatValues(limits(0), OPTIONS)
    expect(values['5h.reset']).toBe('now')
    expect(values['5h.resetAt']).toBe('00:00')
  })

  it.each([Number.NaN, Infinity, -Infinity, 8.64e15 + 1])(
    'treats reset %s as missing instead of throwing',
    (resetsAt) => {
      const values = buildUsageFormatValues(limits(resetsAt), OPTIONS)
      expect(values['5h']).toBe('14%')
      expect(values['5h.reset']).toBe('')
      expect(values['5h.resetAt']).toBe('')
      expect(renderUsageFormatTemplate('{5h}[ ({5h.reset})][ @ {5h.resetAt}]', values)).toBe('14%')
    }
  )
})

it('omits empty quota groups but retains the Kimi API balance and template spacing', () => {
  const template = '[{5h} {5h.reset} ][{7d.resetAt} ][{30d} ][{fable} ]{provider}  {balance}'
  expect(renderKimiBalanceTemplate(template, '¥1.23', translate)).toBe('Kimi API  ¥1.23')
  expect(renderKimiBalanceTemplate('[{5h} {balance}]', '< ¥0.01', translate)).toBe('< ¥0.01')
})
