import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  formatApiSpend,
  type ApiSpendDisplay
} from '../../../../../shared/agent-usage/display/api-spend-format'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { Translate } from '@/i18n/use-translate'
import type { StatusBarUsageSection } from '../composition/status-bar-usage-sections'
import {
  formatBareUsagePercentage,
  formatUsagePercentageLabel,
  usageLimitName
} from './usage-percentage-label'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import { isGroupedUsagePool } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { getEarlierReadingLabel } from '../../../../../shared/agent-usage/status-copy/earlier-reading-copy'
import {
  getHeadlineLimits,
  getUsageHeadlineSection,
  type UsageSection
} from './usage-headline-sections'
import { formatPoolWindowLabel } from './usage-pool-label'
import { getUsageChipDescription } from './UsageErrorAlert'
import { formatBalanceOnlyLabel } from './format-compact-extra-usage'

/**
 * What a compact chip stands for, named in full: "Claude Fable 96% used", "Cursor Models 64% used".
 * Why the caller passes the headline: chips already derived it, so the title must not re-derive it.
 */
export function formatUsageChipTitle(
  p: ProviderRateLimits,
  headline: StatusBarUsageSection | undefined,
  display: UsagePercentageDisplay,
  t: Translate
): string {
  const providerName = getProviderDisplayName(p.provider)
  if (!headline) {
    const balance = formatBalanceOnlyLabel(p, t)
    return balance ? `${providerName} ${balance}` : providerName
  }
  const name = headline.label
  const subject =
    !name || name.startsWith(providerName) ? name || providerName : `${providerName} ${name}`
  return `${subject} ${formatUsagePercentageLabel(headline.window.usedPercent, display, t)}`
}

/** A chip's two limits: "5h 12% · Weekly 100% used". The chip's own number is always one of them. */
function formatUsageLimits(
  p: ProviderRateLimits,
  limits: readonly UsageSection[],
  display: UsagePercentageDisplay,
  t: Translate
): string {
  if (!limits.some(({ window }) => Number.isFinite(window.usedPercent))) {
    return t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')
  }
  return limits
    .map((limit, index) => {
      const format =
        index === limits.length - 1 ? formatUsagePercentageLabel : formatBareUsagePercentage
      return `${usageLimitName(p, limit, t)} ${format(limit.window.usedPercent, display, t)}`
    })
    .join(' · ')
}

/** A Detailed chip shortens its group names, so its hover lists every group in full. */
function formatUsageGroups(
  p: ProviderRateLimits,
  display: UsagePercentageDisplay,
  t: Translate
): string {
  const groups = Map.groupBy((p.buckets ?? []).filter(isGroupedUsagePool), ({ group }) => group)
  return [...groups]
    .map(([group, windows]) => {
      const limits = windows.map((window) => ({ window, label: formatPoolWindowLabel(window, t) }))
      return `${group}: ${formatUsageLimits(p, limits, display, t)}`
    })
    .join('\n')
}

/** What a status bar chip's hover says; `named` starts it with the agent for lists of chips. */
export function formatUsageChipReading(
  p: ProviderRateLimits,
  display: UsagePercentageDisplay,
  t: Translate,
  locale: string,
  { groups = false, named = false }: { groups?: boolean; named?: boolean } = {}
): string {
  if (p.apiSpend) {
    return formatApiSpendChipTitle(p, p.apiSpend, t, locale)
  }
  const name = getProviderDisplayName(p.provider)
  const billing = antigravityChatBillingSource(p.usageMetadata?.chatBilledMethod, t)
  if (billing) {
    return `${name} · ${billing.label}`
  }
  const notice = getUsageChipDescription(p, t)
  if (notice) {
    return notice
  }
  const headline = getUsageHeadlineSection(p, t, 'all')
  const reading = !headline
    ? formatUsageChipTitle(p, undefined, display, t)
    : groups && isGroupedUsagePool(headline.window)
      ? formatUsageGroups(p, display, t)
      : formatUsageLimits(p, getHeadlineLimits(p, headline.window, t), display, t)
  const earlier = getEarlierReadingLabel(p, t, locale)
  return [named && headline ? `${name}: ${reading}` : reading, earlier].filter(Boolean).join('\n')
}

/** OpenCode's spend covers every provider it bills, not only Go, so it drops "Go". */
export function getUsageRowProviderName(p: ProviderRateLimits): string {
  return p.provider === 'opencode-go' && p.apiSpend
    ? 'OpenCode'
    : getProviderDisplayName(p.provider)
}

/** The muted label after an API-key chip's amount; the narrow bar keeps only "tok" for tokens. */
export function formatApiSpendUnit(display: ApiSpendDisplay, t: Translate, narrow = false): string {
  if (narrow) {
    return display.tokens
      ? t('auto.components.status.bar.usageChipTitle.apiSpendTokens', 'tok')
      : ''
  }
  return display.tokens
    ? t('auto.components.status.bar.usageChipTitle.apiSpendTokensToday', 'tok today')
    : t('auto.components.status.bar.usageChipTitle.apiSpendToday', 'today')
}

/** One-line spend for rows and labels: "~$4.20 today", "1.2M tok today". */
export function formatApiSpendText(display: ApiSpendDisplay, t: Translate): string {
  return display.tokens
    ? t('auto.components.status.bar.usageChipTitle.apiSpendTokensText', '{{amount}} tok today', {
        amount: display.amount
      })
    : t('auto.components.status.bar.usageChipTitle.apiSpendText', '{{amount}} today', {
        amount: display.amount
      })
}

/** Hover for an API-key chip: who bills it, today's estimate and tokens, and why it is an estimate. */
export function formatApiSpendChipTitle(
  p: ProviderRateLimits,
  spend: ProviderApiSpend,
  t: Translate,
  locale: string
): string {
  const providerName = getUsageRowProviderName(p)
  const display = formatApiSpend(spend, locale)
  const heading = t('auto.components.status.bar.usageChipTitle.apiKey', '{{provider}} · API key', {
    provider: providerName
  })
  if (display.idle) {
    return [
      heading,
      t('auto.components.status.bar.usageChipTitle.noUsageToday', 'Today: no usage yet')
    ].join('\n')
  }
  const tokens = t('auto.components.status.bar.usageChipTitle.tokens', '{{tokens}} tokens', {
    tokens: formatContextTokenCount(spend.tokens)
  })
  // Why "on this machine": the stores total every local login, not only this API key.
  const today = (value: string): string =>
    t('auto.components.status.bar.usageChipTitle.todayHere', 'Today on this machine: {{value}}', {
      value
    })
  if (display.tokens) {
    return [
      heading,
      today(tokens),
      spend.pricesKnown
        ? t(
            'auto.components.status.bar.usageChipTitle.noListPrice',
            'Cost unknown: no list price for this model'
          )
        : t(
            'auto.components.status.bar.usageChipTitle.logsHaveNoPrices',
            'Cost unknown: {{provider}} logs have no prices',
            { provider: providerName }
          )
    ].join('\n')
  }
  return [
    heading,
    today(`${display.amount} · ${tokens}`),
    spend.partlyUnpriced
      ? t(
          'auto.components.status.bar.usageChipTitle.partlyPriced',
          'Estimated at API list prices. Some models have no price, so the real cost is higher.'
        )
      : t('auto.components.status.bar.usageChipTitle.listPrices', 'Estimated at API list prices')
  ].join('\n')
}
