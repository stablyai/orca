import { appStoreActions } from '@/store/actions'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { SettingsSwitchRow } from '@/components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { useCloudWorkspace } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { useAppStore } from '@/store'
import { ORCA_CLOUD_IDLE_SLEEP_MINUTES } from '../../../../../shared/hosted-sandbox/hosted-sandbox-wire'

/** Orca Cloud: start waking a sleeping sandbox on intent (see cloud-predictive-wake.ts). */
export function CloudPredictiveWakeSetting(): React.JSX.Element {
  const enabled = useAppStore((s) => s.settings?.orcaCloudPredictiveWake !== false)
  const updateSettings = appStoreActions.updateSettings
  // The control plane reports the idle window with each workspace status; the shared constant
  // is only the fallback before any status has arrived.
  const reported = useCloudWorkspace(
    (s) =>
      Object.values(s.status).find((entry) => entry.status?.idleSleepMinutes)?.status
        ?.idleSleepMinutes ?? null
  )
  return (
    <CloudPredictiveWakeSettingView
      enabled={enabled}
      idleMinutes={reported ?? ORCA_CLOUD_IDLE_SLEEP_MINUTES}
      onToggle={() => void updateSettings({ orcaCloudPredictiveWake: !enabled })}
    />
  )
}

export function CloudPredictiveWakeSettingView({
  enabled,
  idleMinutes,
  onToggle
}: {
  enabled: boolean
  idleMinutes: number
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'auto.components.settings.orcaCloudPredictiveWake.title',
    'Wake sleeping workspaces early'
  )
  // The same group and switch row as every upstream setting (Linear-style Settings).
  return (
    <SettingsGroup
      title={t('auto.components.settings.orcaCloudPredictiveWake.group', 'Orca Cloud')}
    >
      <SettingsSwitchRow
        label={title}
        description={t(
          'auto.components.settings.orcaCloudPredictiveWake.description',
          'Starts waking a workspace when you hover it or return to Orca, so it opens faster. Unopened, it sleeps again after {{count}} minutes. Early wakes add to your usage.',
          {
            count: idleMinutes,
            defaultValue_one:
              'Starts waking a workspace when you hover it or return to Orca, so it opens faster. Unopened, it sleeps again after {{count}} minute. Early wakes add to your usage.'
          }
        )}
        checked={enabled}
        onChange={onToggle}
      />
    </SettingsGroup>
  )
}
