import { uiNumberFormat } from '@/i18n/ui-intl-formatters'

const ONE_DECIMAL: Intl.NumberFormatOptions = {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  useGrouping: false
}

/** `678.0`, or `678,0` in languages with a decimal comma. */
export function formatOneDecimal(value: number, intlLocale?: string): string {
  return uiNumberFormat(ONE_DECIMAL, intlLocale).format(value)
}

// Expects value >= 1000; callers format smaller values themselves.
export function formatCompactThousandsAndUp(value: number, millionSuffix: 'm' | 'M'): string {
  // Why: pick the unit after rounding, so 999,500 reads 1.0m (not 1000k) and 999,500,000 reads 1.0B (not 1000M).
  let unit = 1000
  let suffix = 'k'
  if (Math.round(value / 1_000_000) >= 1000) {
    unit = 1_000_000_000
    suffix = millionSuffix === 'M' ? 'B' : 'b'
  } else if (Math.round(value / 1000) >= 1000) {
    unit = 1_000_000
    suffix = millionSuffix
  }

  const tenths = Math.round(value / (unit / 10))
  const amount = tenths >= 100 ? (value / unit).toFixed(0) : formatOneDecimal(tenths / 10)
  return `${amount}${suffix}`
}
