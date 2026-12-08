import { useCallback, useState } from 'react'
import { Clock } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useWakaTimeHostStatusEntry } from '@/runtime/wakatime/wakatime-status-store'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useServerSettingValue,
  useSettingsHostLabel,
  type HostSetting,
  type HostSettingsReply
} from '../host-scope/use-host-setting'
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
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}

export function HourTrackingSettingsPane({
  hostScope,
  settings,
  updateSettings
}: HourTrackingSettingsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const [selectedProvider, setSelectedProvider] = useState<HourTrackingProviderId>('wakatime')
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostStatusEntry = useWakaTimeHostStatusEntry(hostScope.target)
  const wakatimeSnapshot = hostStatusEntry.snapshot
  const environmentId =
    hostScope.available && hostScope.target.kind === 'environment'
      ? hostScope.target.environmentId
      : null

  const readRemoteWakaTime = useCallback(
    (reply: HostSettingsReply): WakaTimeSettings | undefined =>
      reply.wakatime
        ? normalizeWakaTimeSettings(reply.wakatime, getDefaultWakaTimeSettings())
        : undefined,
    []
  )
  const remoteWakaSetting = useServerSettingValue({
    environmentId,
    read: readRemoteWakaTime,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  const settingState: HostSetting<WakaTimeSettings>['state'] =
    hostScope.target.kind === 'local'
      ? 'ready'
      : !hostScope.available
        ? 'error'
        : remoteWakaSetting.setting.state

  const wakaSettings = normalizeWakaTimeSettings(
    hostScope.target.kind === 'local'
      ? settings.wakatime
      : remoteWakaSetting.setting.state === 'ready'
        ? remoteWakaSetting.setting.value
        : undefined,
    getDefaultWakaTimeSettings()
  )

  const updateWakaTime = async (next: WakaTimeSettings): Promise<boolean> => {
    if (hostScope.target.kind === 'local') {
      try {
        await updateSettings({ wakatime: next })
        return true
      } catch (error) {
        console.error('Failed to update WakaTime settings:', error)
        toast.error(getHostSettingUpdateFailedMessage(hostLabel, t), {
          description: errorMessage(error)
        })
        return false
      }
    }
    if (!environmentId) {
      return false
    }
    let ok = true
    await remoteWakaSetting.update({ wakatime: next }, next, () => {
      ok = false
    })
    return ok
  }

  const isUnsupported = hostStatusEntry.status === 'unsupported' || settingState === 'unsupported'
  const isUnavailable =
    hostScope.target.kind === 'environment' &&
    (hostStatusEntry.status === 'unavailable' || settingState === 'error')
  const isLoading =
    hostScope.target.kind === 'environment' &&
    (hostStatusEntry.status === 'loading' || settingState === 'loading')

  const wakaStatusLabel = isUnsupported
    ? t('hourTracking.providerStatus.updateRequired', 'Update required')
    : isUnavailable
      ? t('hourTracking.providerStatus.offline', 'Offline')
      : isLoading
        ? t('wakatime.keySource.loading', 'Checking…')
        : !wakaSettings.enabled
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
        <WakaTimeSettingsPane
          hostScope={hostScope}
          hostLabel={hostLabel}
          waka={wakaSettings}
          updateWakaTime={updateWakaTime}
          hostStatusEntry={hostStatusEntry}
          settingState={settingState}
        />
      ) : null}
    </div>
  )
}
