import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { formatBareUsagePercentage } from '@/components/status-bar/usage/usage-percentage-label'
import { formatWindowLabel } from '@/components/status-bar/usage/rate-limit-window-localized-label'
import { formatResetsInCaption } from '@/components/status-bar/usage/usage-reset-caption'
import { getProviderUsageStatusLabel } from '../../../../../../shared/agent-usage/status-copy/usage-error-copy'
import {
  clampUsedPercent,
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import type { RateLimitWindow } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  claudeChatAccountUsage,
  type ClaudeChatAccountUsage
} from './native-chat-claude-account-usage'

type Part = { label: string; window: RateLimitWindow; spent: boolean }

function windowParts(usage: Extract<ClaudeChatAccountUsage, { kind: 'windows' }>): Part[] {
  const parts: Part[] = []
  for (const [label, window] of [
    [usage.session ? formatWindowLabel(usage.session.windowMinutes) : '', usage.session],
    [usage.weekly ? formatWindowLabel(usage.weekly.windowMinutes) : '', usage.weekly],
    ['Fable', usage.fable]
  ] as const) {
    if (window) {
      parts.push({ label, window, spent: clampUsedPercent(window.usedPercent) >= 100 })
    }
  }
  return parts
}

/** The reset that frees the account: the latest among its spent session and weekly windows, or
 *  none when a spent window's reset is unknown. */
function freesAt(usage: Extract<ClaudeChatAccountUsage, { kind: 'windows' }>): number | null {
  let latest: number | null = null
  for (const window of [usage.session, usage.weekly]) {
    if (!window || clampUsedPercent(window.usedPercent) < 100) {
      continue
    }
    if (window.resetsAt === null) {
      return null
    }
    latest = latest === null ? window.resetsAt : Math.max(latest, window.resetsAt)
  }
  return latest
}

function usageTitle(
  accountName: string,
  parts: Part[],
  display: UsagePercentageDisplay,
  updated: string,
  now: number,
  intlLocale: string,
  t: Translate
): string {
  const lines = parts.map((part) => {
    const reset = formatResetsInCaption(part.window.resetsAt, now, intlLocale, t)
    const value = formatBareUsagePercentage(part.window.usedPercent, display, t)
    return reset ? `${part.label} ${value} · ${reset}` : `${part.label} ${value}`
  })
  return [
    t(
      'components.native-chat.claudeAccountUsage.titleHeader',
      '{{account}} on this computer, read {{updated}}',
      { account: accountName, updated }
    ),
    ...lines
  ].join('\n')
}

/** A saved account's session, weekly and Fable windows on this computer, from a reading taken for
 *  that account alone. No reading shows as such, so an unread account never looks free. */
export function NativeChatClaudeAccountUsage({
  accountId,
  accountName
}: {
  accountId: string
  accountName: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const now = useNow(60_000)
  const settings = useAppStoreKey('settings')
  const rateLimits = useAppStoreKey('rateLimits')
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const usage = claudeChatAccountUsage(rateLimits, settings, accountId, now)
  const muted = 'block truncate text-2xs text-muted-foreground'
  switch (usage.kind) {
    case 'not-read':
      return (
        <span className={muted} data-claude-account-usage="not-read">
          {t('components.native-chat.claudeAccountUsage.notRead', 'Usage not read yet')}
        </span>
      )
    case 'reading':
      return (
        <span className={muted} data-claude-account-usage="reading">
          {t('accounts.usageRead.reading', 'Reading usage…')}
        </span>
      )
    case 'api-key':
      return (
        <span className={muted} data-claude-account-usage="api-key">
          {t(
            'components.native-chat.claudeAccountUsage.apiKey',
            'API key billing · no plan limits'
          )}
        </span>
      )
    case 'unavailable':
      return (
        <span className={muted} data-claude-account-usage="unavailable">
          {usage.reading
            ? getProviderUsageStatusLabel(usage.reading, t)
            : t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')}
        </span>
      )
    case 'windows': {
      const parts = windowParts(usage)
      const updated = formatUiRelativeTime(usage.updatedAt - now, intlLocale)
      const frees = usage.limited ? formatResetsInCaption(freesAt(usage), now, intlLocale, t) : null
      return (
        <span
          className={`flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-2xs tabular-nums text-muted-foreground ${usage.refreshing ? 'animate-pulse motion-reduce:animate-none' : ''}`}
          data-claude-account-usage={usage.limited ? 'limited' : usage.stale ? 'stale' : 'windows'}
          title={usageTitle(accountName, parts, display, updated, now, intlLocale, t)}
        >
          {usage.limited ? (
            <span className="font-medium text-destructive">
              {frees
                ? t(
                    'components.native-chat.claudeAccountUsage.limitedResets',
                    'Limit reached, {{resets}}',
                    { resets: frees }
                  )
                : t('components.native-chat.claudeAccountChip.limitReached', 'Limit reached')}
            </span>
          ) : null}
          {parts.map((part) => (
            <span key={part.label} className={part.spent ? 'text-destructive' : undefined}>
              {`${part.label} ${formatBareUsagePercentage(part.window.usedPercent, display, t)}`}
            </span>
          ))}
          {usage.stale ? (
            <span className="italic">
              {t('components.native-chat.claudeAccountUsage.asOf', 'read {{updated}}', {
                updated
              })}
            </span>
          ) : null}
        </span>
      )
    }
  }
}
