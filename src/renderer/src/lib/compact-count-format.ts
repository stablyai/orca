// Expects value >= 1000; callers format smaller values themselves.
export function formatCompactThousandsAndUp(value: number, millionSuffix: 'm' | 'M'): string {
  // Why: pick the unit after rounding, so 999,500 reads 1.0m (not 1000k) and 999,500,000 reads 1.0B (not 1000M).
  const billionSuffix = millionSuffix === 'M' ? 'B' : 'b'
  if (Math.round(value / 1_000_000) >= 1000) {
    return `${(value / 1_000_000_000).toFixed(Math.round(value / 100_000_000) >= 100 ? 0 : 1)}${billionSuffix}`
  }
  if (Math.round(value / 1000) >= 1000) {
    return `${(value / 1_000_000).toFixed(Math.round(value / 100_000) >= 100 ? 0 : 1)}${millionSuffix}`
  }
  return `${(value / 1000).toFixed(Math.round(value / 100) >= 100 ? 0 : 1)}k`
}
