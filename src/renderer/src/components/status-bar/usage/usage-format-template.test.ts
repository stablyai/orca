import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageFormatValues,
  getUsageFormatResetTimestamps,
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

  it('names the period once the reset passed, so a bracket group keeps its percentage', () => {
    const values = buildUsageFormatValues(limits(0), OPTIONS)
    expect(values['5h.reset']).toBe('5h')
    expect(values['5h.resetAt']).toBe('00:00')
    expect(renderUsageFormatTemplate('{provider}[ | 5h: {5h} ({5h.reset})]', values)).toBe(
      'Claude | 5h: 14% (5h)'
    )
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

describe('buildUsageFormatValues window duration matching', () => {
  it.each([
    ['28-day month', 28 * 24 * 60],
    ['31-day month', 31 * 24 * 60]
  ])('matches calendar-month monthly windows (%s) for {30d} placeholders', (_label, minutes) => {
    const resetsAt = NOW + 3.25 * 60 * 60_000
    const cursorLimits: ProviderRateLimits = {
      provider: 'cursor',
      session: null,
      weekly: null,
      monthly: { usedPercent: 42, windowMinutes: minutes, resetsAt, resetDescription: null },
      updatedAt: NOW,
      error: null,
      status: 'ok'
    }
    const values = buildUsageFormatValues(cursorLimits, OPTIONS)
    expect(values['30d']).toBe('42%')
    expect(values['30d.reset']).toBe('3h 15m')
    expect(values['30d.resetAt']).toBe('13:15')
    expect(renderUsageFormatTemplate('{provider}[ | 30d: {30d}]', values)).toBe('Cursor | 30d: 42%')
    expect(getUsageFormatResetTimestamps(cursorLimits)).toEqual([
      undefined,
      undefined,
      undefined,
      resetsAt
    ])
  })
})
