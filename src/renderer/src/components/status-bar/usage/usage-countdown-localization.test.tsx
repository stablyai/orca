// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getIntlLocale, i18n, translate } from '@/i18n/i18n'
import de from '@/i18n/locales/de.json'
import fr from '@/i18n/locales/fr.json'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { useAppStore } from '@/store/index'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ZcodeUsageWindowView } from '../../settings/accounts/usage/zcode-plan-usage-windows'
import { StatusBarUsageFormatSetting } from '../../settings/appearance/StatusBarUsageFormatSetting'
import { formatResetCreditExpiry } from './provider-usage-labels'
import { ProviderPanel } from './provider-usage-panel'
import {
  formatCompactResetDuration,
  formatRateLimitWindowChipLabel
} from './rate-limit-window-localized-label'
import { ProviderSegment } from './StatusBarProviderSegment'
import { GroupedPoolUsage } from './usage-grouped-pools'
import { useUsageAfterReset } from './useResetCountdownClock'
import { getTightestUsageSection, getUsageHeadlineSection } from './usage-headline-sections'

const NOW = Date.UTC(2026, 0, 2, 10, 0)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const TEMPLATE = '{provider} {5h.reset}[ | 7d: {7d.reset}]'
let previousLanguage: string
let previousFormat: ReturnType<typeof useAppStore.getState>['statusBarUsageFormat']
let previousDisplay: ReturnType<typeof useAppStore.getState>['usagePercentageDisplay']
let previousFrenchBundle: Record<string, unknown> | undefined
let previousGermanBundle: Record<string, unknown> | undefined

function usageWindow(
  windowMinutes: number,
  resetsAt: number | null,
  usedPercent = 40
): RateLimitWindow {
  return { windowMinutes, resetsAt, usedPercent, resetDescription: null }
}

function limits(weekly: RateLimitWindow | null): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    session: usageWindow(300, NOW + 3 * HOUR + 54 * MINUTE),
    weekly,
    updatedAt: NOW,
    error: null
  }
}

async function selectLanguage(language: string): Promise<void> {
  await act(async () => {
    await i18n.changeLanguage(language)
  })
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  previousLanguage = i18n.language
  previousFrenchBundle = structuredClone(i18n.getResourceBundle('fr', 'translation'))
  previousGermanBundle = structuredClone(i18n.getResourceBundle('de', 'translation'))
  previousFormat = useAppStore.getState().statusBarUsageFormat
  previousDisplay = useAppStore.getState().usagePercentageDisplay
  i18n.addResourceBundle('fr', 'translation', fr)
  i18n.addResourceBundle('de', 'translation', de)
  useAppStore.setState({ statusBarUsageFormat: { template: '' }, usagePercentageDisplay: 'used' })
  await selectLanguage('en')
})

afterEach(async () => {
  cleanup()
  i18n.removeResourceBundle('fr', 'translation')
  i18n.removeResourceBundle('de', 'translation')
  if (previousFrenchBundle) {
    i18n.addResourceBundle('fr', 'translation', previousFrenchBundle)
  }
  if (previousGermanBundle) {
    i18n.addResourceBundle('de', 'translation', previousGermanBundle)
  }
  await selectLanguage(previousLanguage)
  useAppStore.setState({
    statusBarUsageFormat: previousFormat,
    usagePercentageDisplay: previousDisplay
  })
  vi.useRealTimers()
})

it('rebuilds mounted template values and the fixed settings preview when the active catalog changes', async () => {
  useAppStore.setState({ statusBarUsageFormat: { template: TEMPLATE } })
  const usage = limits(usageWindow(10080, NOW + 57 * HOUR))
  const view = render(
    <TranslationScopeProvider>
      <ProviderSegment p={usage} display="used" />
      <ProviderSegment p={limits(null)} display="used" />
      <StatusBarUsageFormatSetting format={{ template: TEMPLATE }} onChange={() => {}} />
    </TranslationScopeProvider>
  )

  expect(view.getByText('Claude 3h 54m | 7d: 2d 9h')).toBeTruthy()
  expect(view.getByText('Claude 3h 54m')).toBeTruthy()
  expect(view.getByText('Claude 3h 15m | 7d: 2d 15h')).toBeTruthy()

  await selectLanguage('fr')
  const frenchIntlLocale = getIntlLocale()
  expect(view.getByText('Claude 3h 54min | 7d: 2j 9h')).toBeTruthy()
  expect(view.getByText('Claude 3h 54min')).toBeTruthy()
  expect(view.getByText('Claude 3h 15min | 7d: 2j 15h')).toBeTruthy()
  expect(view.getByText('temps restant avant réinitialisation, p. ex. 3h 15min')).toBeTruthy()

  act(() => {
    i18n.addResourceBundle(
      'fr',
      'translation',
      { auto: { components: { status: { bar: { StatusBar: { resetMinuteSuffix: 'mn' } } } } } },
      true,
      true
    )
  })

  expect(getIntlLocale()).toBe(frenchIntlLocale)
  expect(view.getByText('Claude 3h 54mn | 7d: 2j 9h')).toBeTruthy()
  expect(view.getByText('Claude 3h 15mn | 7d: 2j 15h')).toBeTruthy()
})

it('uses the active duration notation in verbose chips, warning pools, expiry and Z.ai rows', async () => {
  const reset = usageWindow(300, NOW + 47 * MINUTE, 90)
  const pool = { ...reset, group: 'Gemini', name: 'Gemini 5h' }
  const codex: ProviderRateLimits = {
    ...limits(null),
    provider: 'codex',
    session: null,
    rateLimitResetCredits: { availableCount: 2, nextExpiresAt: reset.resetsAt }
  }
  const view = render(
    <TranslationScopeProvider>
      <ProviderSegment p={{ ...limits(null), session: reset }} display="used" />
      <GroupedPoolUsage visibleBuckets={[pool]} allBuckets={[pool]} display="used" now={NOW} />
      <ProviderPanel p={codex} />
      <ZcodeUsageWindowView row={{ kind: 'session', window: reset }} now={NOW} />
    </TranslationScopeProvider>
  )

  expect(view.getByText('90% 47m')).toBeTruthy()
  expect(view.getByText('90% 5h (47m)')).toBeTruthy()
  expect(view.getByText('Next expires in 47m')).toBeTruthy()
  expect(view.getByText('5 hours — resets in 47m')).toBeTruthy()

  await selectLanguage('fr')
  expect(view.getByText(/^90\s*% 47min$/)).toBeTruthy()
  expect(view.getByText(/^90\s*% 5h \(47min\)$/)).toBeTruthy()
  expect(view.getByText('La prochaine expire dans 47min')).toBeTruthy()
  expect(view.getByText(/se réinitialise dans 47min$/)).toBeTruthy()
})

it('drops a reset limit within a minute of a clock jump, in the bar and the card, without idle renders', () => {
  const usage = { ...limits(null), session: usageWindow(300, NOW + 2 * HOUR, 100) }
  let barRenders = 0
  function Bar(): React.JSX.Element {
    barRenders += 1
    return <ProviderSegment p={useUsageAfterReset(usage).limits} display="used" />
  }
  const view = render(
    <>
      <div data-testid="bar">
        <Bar />
      </div>
      <div data-testid="card">
        <ProviderPanel p={usage} />
      </div>
    </>
  )
  const shown = (id: string): string => view.getByTestId(id).textContent ?? ''
  expect(shown('bar')).toContain('100%')
  expect(shown('card')).toContain('100%')

  act(() => vi.advanceTimersByTime(30 * MINUTE))
  expect(barRenders).toBe(1)

  vi.setSystemTime(NOW + 8 * HOUR)
  act(() => vi.advanceTimersByTime(MINUTE + 1))
  expect(shown('bar')).toBe('0% 5h')
  expect(shown('card')).not.toContain('100%')
})

it('localizes the default caller and headline return values without changing duration boundaries', async () => {
  await selectLanguage('fr')
  const weekly = usageWindow(10080, NOW + 57 * HOUR, 90)
  const usage = limits(weekly)
  expect(formatRateLimitWindowChipLabel(weekly, NOW)).toBe('2j 9h')
  expect(getUsageHeadlineSection(usage, translate)?.label).toBe('2j 9h')
  expect(getTightestUsageSection(usage, translate)?.label).toBe('2j 9h')

  expect(formatRateLimitWindowChipLabel({ ...weekly, resetsAt: 0 }, NOW)).toBe('now')
  expect(formatResetCreditExpiry(NOW + 47 * MINUTE, 1)).toBe('Expire dans 47min')
  expect(formatResetCreditExpiry(NOW, 1)).toBe('Expire maintenant')
  expect(formatCompactResetDuration(1, translate)).toBe('0min')
  expect(formatCompactResetDuration(24 * HOUR - 1, translate)).toBe('23h 59min')
  expect(formatCompactResetDuration(24 * HOUR, translate)).toBe('1j')
  expect(formatCompactResetDuration(100_000_000 * 24 * HOUR + 23 * HOUR, translate)).toBe(
    '100000000j 23h'
  )

  await selectLanguage('de')
  expect(formatRateLimitWindowChipLabel(weekly, NOW)).toBe('2 Tg. 9 Std.')
  expect(formatCompactResetDuration(1, translate)).toBe('0 Min.')
})
