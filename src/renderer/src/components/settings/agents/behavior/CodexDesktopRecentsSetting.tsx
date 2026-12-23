import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getCodexHistorySharingUnsupported,
  getCodexHistorySharingUpdateFailed
} from './codex-history-sharing-copy'
import {
  getCodexDesktopRecentsDescription,
  getCodexDesktopRecentsTitle
} from './codex-desktop-recents-copy'
import { useHostSetting, useSettingsHostLabel } from '../../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'

export function CodexDesktopRecentsSetting({
  settings,
  updateSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update, readOnly } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'codexHideAllNativeChatsFromDesktop',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getCodexHistorySharingUpdateFailed(hostLabel)
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SettingsSwitchRow
      label={getCodexDesktopRecentsTitle(t)}
      description={
        setting.state === 'unsupported'
          ? getCodexHistorySharingUnsupported(hostLabel, t)
          : getCodexDesktopRecentsDescription(t)
      }
      checked={enabled}
      disabled={setting.state !== 'ready' || !hostScope.available || readOnly}
      onChange={() => void update(!enabled)}
    />
  )
}
