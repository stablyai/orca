export function formatUsd(value: number, fractionDigits: number, intlLocale: string): string {
  return value.toLocaleString(intlLocale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  })
}
