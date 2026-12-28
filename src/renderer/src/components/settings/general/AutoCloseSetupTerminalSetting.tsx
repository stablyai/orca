import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getAutoCloseSetupTerminalSearchEntry } from './general-workspace-search-descriptors'

/** The host that runs a workspace's Setup decides whether its tab closes, so this reads and writes that host. */
export function AutoCloseSetupTerminalSetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'autoCloseSetupTerminalOnSuccess',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const title = t('settings.general.autoCloseSetupTerminal.title', 'Close Setup tab on success')
  const description = t(
    'settings.general.autoCloseSetupTerminal.description',
    'Automatically close the Setup terminal tab after a setup script succeeds. Failed or interacted-with tabs stay open.'
  )
  const checked = setting.state === 'ready' && setting.value
  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.autoCloseSetupTerminal}
      title={title}
      description={description}
      keywords={getAutoCloseSetupTerminalSearchEntry().keywords}
    >
      <SettingsSwitchRow
        label={title}
        description={
          setting.state === 'unsupported' || readOnly
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : description
        }
        checked={checked}
        disabled={setting.state !== 'ready' || readOnly || !hostScope.available}
        onChange={() => void update(!checked)}
      />
    </SearchableSetting>
  )
}
