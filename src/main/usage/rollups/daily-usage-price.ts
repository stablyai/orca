export type DailyUsagePrice = {
  estimatedCostUsd: number | null
  hasUnpricedModels: boolean
}

/** Shared pricing for Stats & Usage and the today read; `visit` lets a caller total its own fields in the same pass. */
export function priceDailyUsage<Row extends { model: string | null }>(
  rows: readonly Row[],
  estimateCostUsd: (model: string | null, row: Row) => number | null,
  visit?: (row: Row) => void
): DailyUsagePrice {
  let estimatedCostUsd: number | null = null
  let hasUnpricedModels = false
  for (const row of rows) {
    visit?.(row)
    const cost = estimateCostUsd(row.model, row)
    if (cost !== null) {
      estimatedCostUsd = (estimatedCostUsd ?? 0) + cost
    } else if (row.model !== null) {
      hasUnpricedModels = true
    }
  }
  return { estimatedCostUsd, hasUnpricedModels }
}
