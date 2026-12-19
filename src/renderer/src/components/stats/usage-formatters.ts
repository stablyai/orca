import { getIntlLocale, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

const TOKEN_UNITS_BELOW_BILLION = [
  { divisor: 1_000, suffix: 'k' },
  { divisor: 1_000_000, suffix: 'M' }
] as const

export function formatTokens(value: number, intlLocale: string = getIntlLocale()): string {
  if (value < 1_000) {
    return value.toLocaleString(intlLocale)
  }
  // Why: pick each unit from the printed value so 999,960 reads "1.0M", not "1000.0k".
  for (const { divisor, suffix } of TOKEN_UNITS_BELOW_BILLION) {
    const printed = (value / divisor).toFixed(1)
    if (Number(printed) < 1_000) {
      return `${printed}${suffix}`
    }
  }
  return `${(value / 1_000_000_000).toFixed(1)}B`
}

/** A share as a percent; within 1% of either end it keeps two decimals, so 99.98% never reads 100%. */
export function formatSharePercent(value: number | null): string {
  if (value === null) {
    return 'n/a'
  }
  const percent = value * 100
  if (percent > 0 && percent < 1) {
    return `${Math.max(Math.round(percent * 100) / 100, 0.01).toFixed(2)}%`
  }
  if (percent > 99 && percent < 100) {
    return `${Math.min(Math.round(percent * 100) / 100, 99.99).toFixed(2)}%`
  }
  return `${Math.round(percent)}%`
}

export function formatCost(value: number | null): string {
  if (value === null) {
    return 'n/a'
  }
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}

export function formatUpdatedAt(
  timestamp: number | null,
  t: Translate = translate,
  intlLocale: string = getIntlLocale()
): string {
  if (!timestamp) {
    return t('auto.components.stats.usageFormatters.notScannedYet', 'Not scanned yet')
  }
  return t('auto.components.stats.usageFormatters.updatedAt', 'Updated {{time}}', {
    time: new Date(timestamp).toLocaleString(intlLocale)
  })
}

export function formatUnknownLocationLabel(label: string): string {
  if (label === 'Unknown location') {
    return translate('auto.components.stats.usageFormatters.unknownLocation', 'Unknown location')
  }
  return label
}

export function formatUsageProjectLabel(label: string): string {
  return formatUnknownLocationLabel(label)
}

export function formatSessionTime(timestamp: string, intlLocale: string = getIntlLocale()): string {
  const parsed = new Date(timestamp)
  if (Number.isNaN(parsed.getTime())) {
    return timestamp
  }
  return parsed.toLocaleString(intlLocale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}
