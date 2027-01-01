import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getAutomaticUpdatesSearchEntry } from './updates-search'

const NO_LOCAL_SETTINGS = {}
const ignoreLocalUpdate = (): void => {}
const updatesItself = (entry: RuntimeEnvironmentStatus | undefined): boolean => {
  const support = entry?.status?.remoteUpdateSupport
  return support?.automatic === true && support.installMode === 'supervised-headless-serve'
}

/** Only for the picked server, and only while it is one that can restart itself onto an update. */
export function ServerAutomaticUpdatesSetting({
  hostScope,
  forceVisible = false
}: {
  hostScope: SettingsHostScope
  forceVisible?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { target, available } = hostScope
  const host = useSettingsHostLabel(target)
  const canUpdateItself = useRuntimeHostStatusSelector(
    target.kind === 'environment' ? target.environmentId : null,
    updatesItself
  )
  const { setting, readOnly, update } = useHostSetting({
    owner: target,
    available,
    settingKey: 'serverAutomaticUpdates',
    localSettings: NO_LOCAL_SETTINGS,
    updateLocalSettings: ignoreLocalUpdate,
    updateFailedMessage: getHostSettingUpdateFailedMessage(host, t)
  })
  const [pending, setPending] = useState<boolean | null>(null)
  if (
    target.kind !== 'environment' ||
    !canUpdateItself ||
    (setting.state !== 'ready' && setting.state !== 'error')
  ) {
    return null
  }
  const title = t('settings.automaticUpdates.serverTitle', 'Update {{host}} automatically', {
    host
  })
  const description =
    setting.state === 'error'
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : t(
          'settings.automaticUpdates.serverDescription',
          'Orca installs new versions there and restarts only when nothing is running on it.'
        )
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getAutomaticUpdatesSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={pending ?? (setting.state === 'ready' && setting.value)}
        disabled={!available || readOnly || pending !== null || setting.state !== 'ready'}
        onChange={(checked) => {
          setPending(checked)
          void update(checked).finally(() => setPending(null))
        }}
      />
    </SearchableSetting>
  )
}
