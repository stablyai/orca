import { afterEach, beforeEach, expect, it } from 'vitest'
import { i18n, translate as t } from '@/i18n/i18n'
import de from '@/i18n/locales/de.json'
import es from '@/i18n/locales/es.json'
import fr from '@/i18n/locales/fr.json'
import pt from '@/i18n/locales/pt.json'
import ru from '@/i18n/locales/ru.json'
import { formatCreditCount } from '../../../../../shared/agent-usage/display/credit-count-format'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import { formatCompactExtraUsage } from './format-compact-extra-usage'
import { renderUncappedBalanceLine } from './provider-extra-usage-section'

const TEST_CATALOGS = { de, es, fr, pt, ru } as const

let previousLanguage: string
let previousBundles: Map<string, Record<string, unknown> | undefined>

const currency = (balance: number | null) => ({
  enabled: true,
  disabledReason: null,
  resetsAt: null,
  unit: 'currency' as const,
  balance,
  currencyCode: 'USD',
  spent: null,
  spendLimit: null,
  spentPercent: null
})

const credits = (balance: number, unlimited = false) => ({
  enabled: true,
  disabledReason: null,
  resetsAt: null,
  unit: 'credits' as const,
  balance,
  unlimited
})

beforeEach(async () => {
  previousLanguage = i18n.language
  previousBundles = new Map()
  for (const [locale, catalog] of Object.entries(TEST_CATALOGS)) {
    previousBundles.set(locale, structuredClone(i18n.getResourceBundle(locale, 'translation')))
    i18n.addResourceBundle(locale, 'translation', catalog, true, true)
  }
  await i18n.changeLanguage('en')
})

afterEach(async () => {
  for (const [locale, bundle] of previousBundles) {
    i18n.removeResourceBundle(locale, 'translation')
    if (bundle) {
      i18n.addResourceBundle(locale, 'translation', bundle)
    }
  }
  await i18n.changeLanguage(previousLanguage)
})

it('names a currency balance', () => {
  expect(formatCompactExtraUsage(currency(12), t)).toBe(`${formatCurrencyAmount(12, 'USD')} bal`)
})

it('an unavailable currency balance is blank', () => {
  expect(formatCompactExtraUsage(currency(null), t)).toBe('')
})

it('pluralizes credit balances using the rounded displayed count in English', () => {
  const cases: [number, string, string][] = [
    [-1, '0 credits', '0 credits available'],
    [Number.NaN, '0 credits', '0 credits available'],
    [0, '0 credits', '0 credits available'],
    [0.4, '0 credits', '0 credits available'],
    [0.5, '1 credit', '1 credit available'],
    [0.8, '1 credit', '1 credit available'],
    [1, '1 credit', '1 credit available'],
    [1.2, '1 credit', '1 credit available'],
    [1.5, '2 credits', '2 credits available'],
    [40, '40 credits', '40 credits available']
  ]
  for (const [balance, chip, line] of cases) {
    expect(formatCompactExtraUsage(credits(balance), t)).toBe(chip)
    expect(renderUncappedBalanceLine(credits(balance), t)).toBe(line)
  }
  expect(formatCompactExtraUsage(credits(0, true), t)).toBe('Unlimited')
  expect(renderUncappedBalanceLine(credits(0, true), t)).toBe('Unlimited')
})

it('handles Portuguese zero, singular, and plural credit balances', async () => {
  await i18n.changeLanguage('pt')
  expect(formatCompactExtraUsage(credits(0), t)).toBe('0 créditos')
  expect(renderUncappedBalanceLine(credits(0), t)).toBe('0 créditos disponíveis')
  expect(formatCompactExtraUsage(credits(0.4), t)).toBe('0 créditos')
  expect(formatCompactExtraUsage(credits(0.8), t)).toBe('1 crédito')
  expect(renderUncappedBalanceLine(credits(0.8), t)).toBe('1 crédito disponível')
  expect(formatCompactExtraUsage(credits(1.8), t)).toBe('2 créditos')
  expect(renderUncappedBalanceLine(credits(2), t)).toBe('2 créditos disponíveis')
  const million = formatCreditCount(1_000_000)
  expect(formatCompactExtraUsage(credits(1_000_000), t)).toBe(`${million} créditos`)
  expect(renderUncappedBalanceLine(credits(1_000_000), t)).toBe(`${million} créditos disponíveis`)
})

it('selects Russian one, few, and many credit forms from the rounded count', async () => {
  await i18n.changeLanguage('ru')
  const cases: [number, string, string][] = [
    [0, '0 кредитов', 'Доступно 0 кредитов'],
    [0.8, '1 кредит', 'Доступен 1 кредит'],
    [1, '1 кредит', 'Доступен 1 кредит'],
    [2, '2 кредита', 'Доступно 2 кредита'],
    [4, '4 кредита', 'Доступно 4 кредита'],
    [5, '5 кредитов', 'Доступно 5 кредитов'],
    [11, '11 кредитов', 'Доступно 11 кредитов'],
    [21, '21 кредит', 'Доступен 21 кредит']
  ]
  for (const [balance, chip, line] of cases) {
    expect(formatCompactExtraUsage(credits(balance), t)).toBe(chip)
    expect(renderUncappedBalanceLine(credits(balance), t)).toBe(line)
  }
})

it('selects German, Spanish, and French plural forms from the rounded count', async () => {
  await i18n.changeLanguage('de')
  expect(formatCompactExtraUsage(credits(0), t)).toBe('0 Credits')
  expect(formatCompactExtraUsage(credits(0.8), t)).toBe('1 Credit')
  expect(renderUncappedBalanceLine(credits(1), t)).toBe('1 Credit verfügbar')
  expect(formatCompactExtraUsage(credits(2), t)).toBe('2 Credits')

  await i18n.changeLanguage('es')
  expect(formatCompactExtraUsage(credits(0), t)).toBe('0 créditos')
  expect(formatCompactExtraUsage(credits(0.8), t)).toBe('1 crédito')
  expect(renderUncappedBalanceLine(credits(1), t)).toBe('1 crédito disponible')
  expect(formatCompactExtraUsage(credits(2), t)).toBe('2 créditos')

  await i18n.changeLanguage('fr')
  expect(formatCompactExtraUsage(credits(0), t)).toBe('0 crédit')
  expect(renderUncappedBalanceLine(credits(0), t)).toBe('0 crédit disponible')
  expect(formatCompactExtraUsage(credits(1), t)).toBe('1 crédit')
  expect(formatCompactExtraUsage(credits(1.8), t)).toBe('2 crédits')
  expect(renderUncappedBalanceLine(credits(2), t)).toBe('2 crédits disponibles')
})
