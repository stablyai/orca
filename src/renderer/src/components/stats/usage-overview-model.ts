import { buildDailyOverview, countActiveDays } from './usage-overview-daily-series'
import type {
  UsageOverviewDailyPoint,
  UsageOverviewInput,
  UsageOverviewModel,
  UsageProviderOverview
} from './usage-overview-types'
import {
  createClaudeProvider,
  createCodexProvider,
  createMuseProvider,
  createCopilotProvider,
  createOpenCodeProvider
} from './usage-provider-normalization'
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function buildUsageOverview(input: UsageOverviewInput, t?: Translate): UsageOverviewModel {
  const providers = [
    createClaudeProvider(input.claude, t),
    createCodexProvider(input.codex, t),
    createOpenCodeProvider(input.opencode, t),
    createMuseProvider(input.muse, t),
    // An older remote host has no Copilot provider: omit it rather than list it as disabled.
    ...(input.copilot.scanState?.hostUnsupported ? [] : [createCopilotProvider(input.copilot, t)])
  ]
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
  const activityCount = providers.reduce((sum, provider) => sum + provider.activityCount, 0)
  const knownCost = providers.reduce((sum, provider) => sum + (provider.estimatedCostUsd ?? 0), 0)
  const hasKnownCost = providers.some((provider) => provider.estimatedCostUsd !== null)
  // Why: with no priced provider the total already reads n/a; "some prices unavailable" would mislead.
  const hasPartialCost =
    hasKnownCost &&
    providers.some(
      (provider) =>
        provider.hasPartialCost ||
        // Muse never records USD cost by design.
        (provider.hasData && provider.estimatedCostUsd === null && !provider.isUnpriced)
    )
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
    enabledProviderCount: providers.filter((provider) => provider.enabled).length,
    dataProviderCount: providers.filter((provider) => provider.hasData).length,
    hasAnyEnabledProvider: providers.some((provider) => provider.enabled),
    hasAnyData: providers.some((provider) => provider.hasData),
    totalTokens,
    newInputTokens,
    outputTokens,
    cacheTokens,
    reasoningTokens,
    sessions,
    activityCount,
    activeDays: countActiveDays(
      daily.filter((entry) => entry.totalTokens > 0).map((entry) => entry.day)
    ),
    estimatedCostUsd: hasKnownCost ? knownCost : null,
    hasPartialCost,
    cacheShare:
      newInputTokens + cacheTokens > 0 ? cacheTokens / (newInputTokens + cacheTokens) : null,
    daily,
    bestDay,
    lastUpdatedAt
  }
}

export function formatUsageOverviewProviderList(
  providers: UsageProviderOverview[],
  intlLocale: string = getIntlLocale()
): string {
  return new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
    providers.map((provider) => provider.label)
  )
}

export function formatUsageTokens(value: number, intlLocale: string = getIntlLocale()): string {
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(1)}B`
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}k`
  }
  return value.toLocaleString(intlLocale)
}

export function formatUsageCost(value: number | null): string {
  if (value === null) {
    return 'n/a'
  }
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}
