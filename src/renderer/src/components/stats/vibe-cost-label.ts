import type { VibeCostEstimate } from '#shared/agent-usage/analytics/mistral-vibe-usage-types'
import type { Translate } from '@/i18n/use-translate'
import { formatCostWithCoverage } from './usage-formatters'

export function vibeCostLabel(
  row: (VibeCostEstimate & { totalTokens: number }) | null | undefined,
  t: Translate,
  intlLocale: string
): string {
  return formatCostWithCoverage(row, Boolean(row?.unpricedTokens), t, intlLocale)
}
