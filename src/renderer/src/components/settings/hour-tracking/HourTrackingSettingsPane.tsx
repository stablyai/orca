import { useState } from 'react'
import { Clock } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useWakaTimeStatus } from '@/runtime/wakatime/wakatime-status-store'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { WakaTimeSettingsPane } from '../wakatime/WakaTimeSettingsPane'

export type HourTrackingProviderId = 'wakatime'

type HourTrackingProviderMeta = {
  id: HourTrackingProviderId
  name: string
  tagline: string
}

const HOUR_TRACKING_PROVIDERS: readonly HourTrackingProviderMeta[] = [
  {
    id: 'wakatime',
    name: 'WakaTime',
    tagline: 'Automatic coding metrics via wakatime-cli (supports WakaTime, Wakapi & self-hosted).'
  }
]

type HourTrackingSettingsPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}

export function HourTrackingSettingsPane({
  settings,
  updateSettings
}: HourTrackingSettingsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const [selectedProvider, setSelectedProvider] = useState<HourTrackingProviderId>('wakatime')
  const wakatimeSnapshot = useWakaTimeStatus()
  const wakaSettings = normalizeWakaTimeSettings(settings.wakatime, getDefaultWakaTimeSettings())

  const wakaStatusLabel = !wakaSettings.enabled
    ? t('hourTracking.providerStatus.disabled', 'Disabled')
    : wakatimeSnapshot?.paused
      ? t('hourTracking.providerStatus.paused', 'Paused')
      : !wakatimeSnapshot?.hasApiKey
        ? t('hourTracking.providerStatus.notConfigured', 'Not configured')
        : wakatimeSnapshot.connectionState === 'invalid-key'
          ? t('hourTracking.providerStatus.invalidKey', 'Invalid key')
          : wakatimeSnapshot.connectionState === 'offline'
            ? t('hourTracking.providerStatus.offline', 'Offline')
            : wakatimeSnapshot.today?.text
              ? wakatimeSnapshot.today.text
              : t('hourTracking.providerStatus.ready', 'Ready')

  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t('hourTracking.providers.title', 'Providers')}
        description={t(
          'hourTracking.providers.description',
          'Choose and configure time-tracking integrations for Orca.'
        )}
      >
        {HOUR_TRACKING_PROVIDERS.map((provider) => {
          const isSelected = selectedProvider === provider.id
          return (
            <button
              key={provider.id}
              type="button"
              data-settings-row=""
              onClick={() => setSelectedProvider(provider.id)}
              className={cn(
                'flex w-full items-center justify-between gap-4 py-3 text-left transition-colors',
                isSelected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background/80">
                  <Clock className="size-4 text-foreground" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">{provider.name}</div>
                  <div className="truncate text-xs text-muted-foreground">{provider.tagline}</div>
                </div>
              </div>
              <span className="shrink-0 rounded-md border border-border bg-secondary/60 px-2 py-0.5 font-mono text-2xs text-foreground">
                {wakaStatusLabel}
              </span>
            </button>
          )
        })}
      </SettingsGroup>

      {selectedProvider === 'wakatime' ? (
        <WakaTimeSettingsPane settings={settings} updateSettings={updateSettings} />
      ) : null}
    </div>
  )
}
