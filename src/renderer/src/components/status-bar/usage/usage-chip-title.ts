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
import { formatUsagePercentageLabel } from './usage-percentage-label'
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

/** Both stacked quotas for an opted-in compact chip: "Codex 5h 20% used · wk 65% used" (#72032). */
export function formatDualUsageChipTitle(
  p: ProviderRateLimits,
  sections: readonly StatusBarUsageSection[],
  display: UsagePercentageDisplay,
  t: Translate
): string {
  const parts = sections.map(
    (section) =>
      `${section.label} ${formatUsagePercentageLabel(section.window.usedPercent, display, t)}`
  )
  return `${getProviderDisplayName(p.provider)} ${parts.join(' · ')}`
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
