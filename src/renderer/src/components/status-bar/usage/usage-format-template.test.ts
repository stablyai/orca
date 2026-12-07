import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n/i18n'
import de from '@/i18n/locales/de.json'
import fr from '@/i18n/locales/fr.json'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatLocalizedCompactResetDuration } from './rate-limit-window-localized-label'
import { buildUsageFormatValues, renderUsageFormatTemplate } from './usage-format-template'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const now = Date.UTC(2026, 0, 1)

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true)
  i18n.addResourceBundle('de', 'translation', de, true, true)
})

afterAll(() => {
  i18n.removeResourceBundle('fr', 'translation')
  i18n.removeResourceBundle('de', 'translation')
})

afterEach(async () => {
  await i18n.changeLanguage('en')
})

const durations = [
  3 * HOUR + 54 * MIN,
  2 * DAY + 9 * HOUR,
  6 * DAY + 12 * HOUR,
  DAY,
  DAY - 1,
  47 * MIN,
  0
]

describe('formatLocalizedCompactResetDuration', () => {
  it('follows the UI language, not the OS locale', async () => {
    expect(durations.map((ms) => formatLocalizedCompactResetDuration(ms))).toEqual([
      '3h 54m',
      '2d 9h',
      '6d 12h',
      '1d',
      '23h 59m',
      '47m',
      'now'
    ])
    await i18n.changeLanguage('fr')
    expect(durations.map((ms) => formatLocalizedCompactResetDuration(ms))).toEqual([
      '3h 54m',
      '2j 9h',
      '6j 12h',
      '1j',
      '23h 59m',
      '47m',
      'maintenant'
    ])
    // Untranslated units fall back to English instead of leaking keys.
    await i18n.changeLanguage('de')
    expect(formatLocalizedCompactResetDuration(2 * DAY + 9 * HOUR)).toBe('2d 9h')
  })
})

describe('usage format template', () => {
  const template = '{provider}[ 5h: {5h} ({5h.reset})][ · 7j: {7d} ({7d.reset})]'
  const limits: ProviderRateLimits = {
    provider: 'claude',
    session: {
      usedPercent: 9,
      windowMinutes: 300,
      resetsAt: now + 3 * HOUR + 54 * MIN,
      resetDescription: null
    },
    weekly: {
      usedPercent: 29,
      windowMinutes: 10080,
      resetsAt: now + 2 * DAY + 9 * HOUR,
      resetDescription: null
    },
    updatedAt: now,
    error: null,
    status: 'ok'
  }
  const render = (p: ProviderRateLimits): string =>
    renderUsageFormatTemplate(template, buildUsageFormatValues(p, { display: 'used', now }))

  it('localizes reset durations and keeps {7d} placeholders unchanged', async () => {
    expect(render(limits)).toBe('Claude 5h: 9% (3h 54m) · 7j: 29% (2d 9h)')
    await i18n.changeLanguage('fr')
    expect(render(limits)).toBe('Claude 5h: 9% (3h 54m) · 7j: 29% (2j 9h)')
  })

  it('drops optional groups whose window is missing', async () => {
    await i18n.changeLanguage('fr')
    expect(render({ ...limits, weekly: null })).toBe('Claude 5h: 9% (3h 54m)')
  })
})
