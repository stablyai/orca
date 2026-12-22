import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { validResetAt } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCompactResetDuration } from '../../../status-bar/usage/rate-limit-window-localized-label'
import type { CurrentUsage } from '../../../status-bar/usage/useCurrentUsage'
import { Badge } from '../../../ui/badge'
import { LastResetUsage } from './account-usage-limits'

export type ZcodeUsageWindowKind = 'session' | 'weekly' | 'monthly'

export type ZcodeUsageWindowRow = {
  kind: ZcodeUsageWindowKind
  window: RateLimitWindow
}

function windowLabel(kind: ZcodeUsageWindowKind, t: Translate = translate): string {
  if (kind === 'session') {
    return t('auto.components.settings.ZcodePlanAccountsSection.window.session', '5 hours')
  }
  if (kind === 'weekly') {
    return t('auto.components.settings.ZcodePlanAccountsSection.window.weekly', 'Weekly')
  }
  return t('auto.components.settings.ZcodePlanAccountsSection.window.mcp', 'MCP monthly')
}

export function formatWindowReset(
  window: RateLimitWindow,
  now: number,
  t: Translate = translate
): string | null {
  // Why truthy: a zero reset has always meant none reported.
  if (!window.resetsAt || validResetAt(window.resetsAt) === null) {
    return null
  }
  const remaining = window.resetsAt - now
  return remaining > 0 ? formatCompactResetDuration(remaining, t) : null
}

// Render only mapped windows; error/MCP-less snapshots must not invent missing windows.
export function collectZcodeUsageWindows(usage: ProviderRateLimits | null): ZcodeUsageWindowRow[] {
  const rows: ZcodeUsageWindowRow[] = []
  if (usage?.session) {
    rows.push({ kind: 'session', window: usage.session })
  }
  if (usage?.weekly) {
    rows.push({ kind: 'weekly', window: usage.weekly })
  }
  if (usage?.monthly) {
    rows.push({ kind: 'monthly', window: usage.monthly })
  }
  return rows
}

/** Every plan window that has not reset, or the last one that has. */
export function ZcodeUsageWindows({
  rows,
  usage,
  now
}: {
  rows: ZcodeUsageWindowRow[]
  usage: CurrentUsage
  now: number
}): React.JSX.Element {
  const { lastReset } = usage
  if (rows.length === 0 && lastReset) {
    return <LastResetUsage label={lastReset.label} window={lastReset.window} now={usage.now} />
  }
  return (
    <>
      {rows.map((row) => (
        <ZcodeUsageWindowView key={row.kind} row={row} now={now} />
      ))}
    </>
  )
}

export function ZcodeUsageWindowView({
  row,
  now
}: {
  row: ZcodeUsageWindowRow
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const resetLabel = formatWindowReset(row.window, now, t)
  return (
    <div className="flex items-center gap-2 text-xs">
      <Badge variant="secondary">
        <span className="tabular-nums">{Math.round(row.window.usedPercent)}%</span>
      </Badge>
      <span className="text-muted-foreground">
        {windowLabel(row.kind, t)}
        {resetLabel
          ? t(
              'auto.components.settings.ZcodePlanAccountsSection.resetIn',
              ' — resets in {{value0}}',
              { value0: resetLabel }
            )
          : ''}
      </span>
    </div>
  )
}
