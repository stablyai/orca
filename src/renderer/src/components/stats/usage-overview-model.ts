import {
  buildDailyOverview,
  countActiveDays,
  getLoadedUsageRanges
} from './usage-overview-daily-series'
import type {
  CombinedUsageOverview,
  UsageOverviewDailyPoint,
  UsageOverviewInput,
  UsageOverviewModel,
  UsageProviderOverview
} from './usage-overview-types'
import {
  createClaudeProvider,
  createCodexProvider,
  createMuseProvider,
  createOpenCodeProvider
} from './usage-provider-normalization'
import type { Translate } from '@/i18n/use-translate'

export function buildUsageOverview(input: UsageOverviewInput, t?: Translate): UsageOverviewModel {
  const providers = [
    createClaudeProvider(input.claude, t),
    createCodexProvider(input.codex, t),
    createOpenCodeProvider(input.opencode, t),
    createMuseProvider(input.muse, t)
  ]
  const enabled = providers.filter((provider) => provider.enabled)
  const filters = enabled.flatMap(({ filters }) => (filters ? [filters] : []))
  const first = filters[0]
  const knownStartDays = new Set(
    filters.flatMap(({ rangeStartDay }) => (rangeStartDay == null ? [] : [rangeStartDay]))
  )
  const mixedFilters =
    first !== undefined &&
    (filters.some(({ range, scope }) => range !== first.range || scope !== first.scope) ||
      knownStartDays.size > 1)

  const lastUpdatedAt =
    providers.reduce<number | null>(
      (latest, provider) =>
        provider.lastScanCompletedAt && (!latest || provider.lastScanCompletedAt > latest)
          ? provider.lastScanCompletedAt
          : latest,
      null
    ) ?? null

  return {
    providers,
    enabledProviderCount: enabled.length,
    dataProviderCount: providers.filter((provider) => provider.hasData).length,
    hasAnyEnabledProvider: enabled.length > 0,
    hasAnyData: providers.some((provider) => provider.hasData),
    mixedFilters,
    combined:
      first && !mixedFilters && filters.length === enabled.length
        ? buildCombinedUsage(input, enabled, first.range)
        : null,
    lastUpdatedAt
  }
}

function buildCombinedUsage(
  input: UsageOverviewInput,
  providers: UsageProviderOverview[],
  range: CombinedUsageOverview['range']
): CombinedUsageOverview {
  const daily = buildDailyOverview(input)
  const bestDay =
    daily.length === 0
      ? null
      : daily.reduce<UsageOverviewDailyPoint | null>(
          (best, entry) => (!best || entry.totalTokens > best.totalTokens ? entry : best),
          null
        )
  const totalTokens = providers.reduce((sum, provider) => sum + provider.totalTokens, 0)
  const newInputTokens = providers.reduce((sum, provider) => sum + provider.newInputTokens, 0)
  const outputTokens = providers.reduce((sum, provider) => sum + provider.outputTokens, 0)
  const cacheTokens = providers.reduce((sum, provider) => sum + provider.cacheTokens, 0)
  const reasoningTokens = providers.reduce((sum, provider) => sum + provider.reasoningTokens, 0)
  const sessions = providers.reduce((sum, provider) => sum + provider.sessions, 0)
  const knownCost = providers.reduce((sum, provider) => sum + (provider.estimatedCostUsd ?? 0), 0)
  const hasKnownCost = providers.some((provider) => provider.estimatedCostUsd !== null)
  // Why: with no priced provider the total already reads n/a; "some prices unavailable" would mislead.
  const hasPartialCost =
    hasKnownCost &&
    providers.some(
      (provider) =>
        provider.hasPartialCost || (provider.hasData && provider.estimatedCostUsd === null)
    )
  return {
    range,
    totalTokens,
    newInputTokens,
    outputTokens,
    cacheTokens,
    reasoningTokens,
    sessions,
    activeDays: countActiveDays(
      daily.filter((entry) => entry.totalTokens > 0).map((entry) => entry.day)
    ),
    estimatedCostUsd: hasKnownCost ? knownCost : null,
    hasPartialCost,
    cacheShare:
      newInputTokens + cacheTokens > 0 ? cacheTokens / (newInputTokens + cacheTokens) : null,
    daily,
    loadedRanges: getLoadedUsageRanges(input),
    bestDay
  }
}

export function formatUsageCost(value: number | null): string {
  if (value === null) {
    return 'n/a'
  }
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}
