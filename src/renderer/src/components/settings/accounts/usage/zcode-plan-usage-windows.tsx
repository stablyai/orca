import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  ZcodePlanCredentialsStatus,
  ZcodePlanSite
} from '../../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { SecretAtRestProtection } from '../../../../../../shared/secure-storage/secret-at-rest-protection'
import { validResetAt } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  ZcodePlanUsage
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCompactResetDuration } from '../../../status-bar/usage/rate-limit-window-localized-label'
import { Badge } from '../../../ui/badge'

export type ZcodeUsageWindowKind = 'session' | 'weekly' | 'monthly'

export type ZcodeUsageWindowRow = {
  kind: ZcodeUsageWindowKind
  window: RateLimitWindow
}

export type ZcodeDisplayPlan = {
  id: string
  label: string
  site?: ZcodePlanSite
  protection: SecretAtRestProtection | null
  unreadable?: 'sealed-elsewhere' | 'unreadable'
  usage: ProviderRateLimits | null
}

export function zcodePlanSiteLabel(site: ZcodePlanSite, t: Translate = translate): string {
  if (site === 'bigmodel') {
    return t(
      'auto.components.settings.ZcodePlanAccountsSection.site.bigmodel',
      'Zhipu · BigModel (open.bigmodel.cn)'
    )
  }
  return t('auto.components.settings.ZcodePlanAccountsSection.site.zai', 'Z.AI (z.ai)')
}

export function zcodePlanSiteShortLabel(site: ZcodePlanSite, t: Translate = translate): string {
  if (site === 'bigmodel') {
    return t(
      'auto.components.settings.ZcodePlanAccountsSection.siteShort.bigmodel',
      'Zhipu · BigModel'
    )
  }
  return t('auto.components.settings.ZcodePlanAccountsSection.siteShort.zai', 'Z.AI')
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

/** Merge saved credential summaries with live per-plan readings across desktop, remote, and web. */
export function resolveZcodeDisplayPlans({
  status,
  detailsUnavailable,
  fallbackSite,
  fallbackLabel,
  primaryUsage,
  zcodePlans
}: {
  status: ZcodePlanCredentialsStatus | null
  detailsUnavailable: boolean
  fallbackSite: ZcodePlanSite | undefined
  fallbackLabel: string
  primaryUsage: ProviderRateLimits | null
  zcodePlans: readonly ZcodePlanUsage[] | undefined
}): ZcodeDisplayPlan[] {
  if (status && Array.isArray(status.plans)) {
    return status.plans.map((plan, index) => {
      const matched = zcodePlans?.find((entry) => entry.planId === plan.id)
      return {
        id: plan.id,
        label: plan.label || fallbackLabel,
        site: plan.site,
        protection: plan.protection,
        unreadable: plan.unreadable,
        usage: matched ? matched.rateLimits : index === 0 ? primaryUsage : null
      }
    })
  }
  if (detailsUnavailable && zcodePlans && zcodePlans.length > 0) {
    return zcodePlans.map((entry, index) => ({
      id: entry.planId,
      label: entry.label || fallbackLabel,
      site: entry.site ?? (index === 0 ? fallbackSite : undefined),
      protection: null,
      usage: entry.rateLimits ?? (index === 0 ? primaryUsage : null)
    }))
  }
  if (status && !detailsUnavailable && status.apiKeyConfigured) {
    return [
      {
        id: 'legacy',
        label: fallbackLabel,
        site: fallbackSite ?? 'zai',
        protection: status.apiKeyProtection,
        unreadable: status.apiKeyUnreadable,
        usage: primaryUsage
      }
    ]
  }
  return []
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
