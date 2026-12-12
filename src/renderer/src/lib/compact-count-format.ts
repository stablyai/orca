// Expects value >= 1000; callers format smaller values themselves.
export function formatCompactThousandsOrMillions(value: number, millionSuffix: 'm' | 'M'): string {
  // Why: pick unit and precision after rounding, so 999,500 reads 1.0m (not 1000k) and 9,950 reads 10k.
  if (Math.round(value / 1000) >= 1000) {
    return `${(value / 1_000_000).toFixed(Math.round(value / 100_000) >= 100 ? 0 : 1)}${millionSuffix}`
  }
  return `${(value / 1000).toFixed(Math.round(value / 100) >= 100 ? 0 : 1)}k`
}
