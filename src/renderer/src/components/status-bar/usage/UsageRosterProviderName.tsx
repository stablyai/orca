import type { JSX } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  pluginUsageProviderSource,
  type PluginUsageRosterProvider
} from './plugin-usage-roster-provider'

export function PluginUsageProviderName({
  provider
}: {
  provider: PluginUsageRosterProvider
}): JSX.Element {
  const t = useTranslate()
  return (
    <span className="flex min-w-0 flex-col whitespace-normal wrap-anywhere">
      <span className="font-medium text-foreground">{provider.pluginLabel}</span>
      <span className="text-[11px] text-muted-foreground">
        {pluginUsageProviderSource(provider, t)}
      </span>
    </span>
  )
}
