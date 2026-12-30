import { Activity } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Badge } from '../ui/badge'
import { ProviderUsageRow } from './usage-overview-sections'
import type { UsageOverviewModel, UsageProviderId } from './usage-overview-types'

export function UsageOverviewProviders({
  overview,
  knownProviders,
  onEnable
}: {
  overview: UsageOverviewModel
  knownProviders: Record<UsageProviderId, boolean>
  onEnable: (provider: UsageProviderId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const allKnown = Object.values(knownProviders).every(Boolean)
  return (
    <section className="@container space-y-3" data-testid="usage-overview-providers">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-foreground">
            {t('auto.components.stats.UsageOverviewPane.33f7b043d2', 'Providers')}
          </h4>
          <p className="text-xs text-muted-foreground">
            {allKnown
              ? t(
                  'auto.components.stats.UsageOverviewPane.providersEnabledWithData',
                  '{{enabled}} enabled - {{withData}} with data',
                  {
                    enabled: overview.enabledProviderCount,
                    withData: overview.dataProviderCount
                  }
                )
              : '—'}
          </p>
        </div>
        <Badge variant="outline" className="gap-1">
          <Activity className="size-3" />
          {t('auto.components.stats.UsageOverviewPane.sessionCount', '{{formatted}} sessions', {
            count: overview.sessions,
            formatted: overview.sessions.toLocaleString(locale),
            defaultValue_one: '{{formatted}} session'
          })}
        </Badge>
      </div>
      <div className="grid gap-3 @min-[580px]:grid-cols-2">
        {overview.providers.map((provider) => (
          <ProviderUsageRow
            key={provider.id}
            provider={provider}
            totalTokens={overview.totalTokens}
            stateKnown={knownProviders[provider.id]}
            onEnable={() => onEnable(provider.id)}
          />
        ))}
      </div>
    </section>
  )
}
