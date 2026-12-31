export function formatUsd(value: number, fractionDigits: number, intlLocale: string): string {
  return value.toLocaleString(intlLocale, {
    style: 'currency',
    currency: 'USD',
    // Plain "$" in every language: "US$" is too wide for the Spend column.
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  })
}
