import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { Badge } from '@/components/ui/badge'
import { UsageUpdatedAge } from '@/components/status-bar/usage/provider-usage-panel'
import { getWindowSections } from '@/components/status-bar/usage/provider-usage-labels'
import { SearchableSetting } from '@/components/settings/section-layout/SearchableSetting'
import { AccountUsagePercentage } from '../AccountUsagePercentage'

/** One line per limit Grok reported; lines are named only when there is more than one. */
export function GrokUsageSetting({
  usage,
  keywords,
  accountLabel,
  children
}: {
  usage: ProviderRateLimits
  keywords?: string[]
  accountLabel?: string
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const lines = getWindowSections(usage, t).flatMap(({ label, window }) =>
    window ? [{ label, window }] : []
  )
  const named = lines.length > 1
  const monthlyTitle = t('auto.components.settings.GrokAccountsSection.e6dadc1e2b', 'Monthly usage')
  return (
    <SearchableSetting
      title={
        usage.weekly
          ? t('auto.components.settings.GrokAccountsSection.a8f3e2c1b4', 'Weekly credits')
          : monthlyTitle
      }
      description={
        usage.weekly
          ? t(
              'auto.components.settings.GrokAccountsSection.b7e2d9f0a3',
              'Same weekly credit % as the grok /usage screen in the terminal.'
            )
          : t(
              'auto.components.settings.GrokAccountsSection.75e396bf42',
              'Included monthly usage for Grok unified-billing accounts.'
            )
      }
      keywords={usage.monthly ? [...(keywords ?? []), monthlyTitle] : keywords}
      className="py-3"
    >
      <div
        className={
          named
            ? 'grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-xs'
            : 'space-y-1 text-xs'
        }
      >
        {lines.map(({ label, window }, index) => {
          const details = (
            <>
              {window.resetDescription ? (
                <span className="text-muted-foreground">
                  {t('auto.components.settings.GrokAccountsSection.c6d1a8f4e2', 'Resets {{when}}', {
                    when: window.resetDescription
                  })}
                </span>
              ) : null}
              {usage.status === 'error' ? (
                <span className="shrink-0 text-muted-foreground">
                  <UsageUpdatedAge updatedAt={usage.updatedAt} />
                </span>
              ) : null}
              {index === 0 && accountLabel ? (
                <span className="truncate text-muted-foreground">{accountLabel}</span>
              ) : null}
            </>
          )
          return (
            <div key={label} className={named ? 'contents' : 'flex items-center gap-2'}>
              <Badge variant="secondary">
                <AccountUsagePercentage usedPercent={window.usedPercent} />
              </Badge>
              {named ? (
                <>
                  <span className="text-muted-foreground">{label}</span>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2">{details}</div>
                </>
              ) : (
                details
              )}
            </div>
          )
        })}
        {children ? <div className="col-span-full">{children}</div> : null}
      </div>
    </SearchableSetting>
  )
}
