import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getCodexAppVisibilityDescription,
  getCodexAppVisibilityTitle
} from './codex-app-visibility-copy'
import {
  getCodexHistorySharingUnsupported,
  getCodexHistorySharingUpdateFailed
} from './codex-history-sharing-copy'
import { useHostSetting, useSettingsHostLabel } from '../../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'

export function CodexAppVisibilitySetting({
  settings,
  updateSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  /** The host that starts the Codex chats. */
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'codexHideChatsFromCodexApp',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getCodexHistorySharingUpdateFailed(hostLabel)
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SettingsSwitchRow
      label={getCodexAppVisibilityTitle(t)}
      description={
        setting.state === 'unsupported'
          ? getCodexHistorySharingUnsupported(hostLabel, t)
          : getCodexAppVisibilityDescription(t)
      }
      checked={enabled}
      disabled={setting.state !== 'ready' || !hostScope.available}
      onChange={() => void update(!enabled)}
    />
  )
}
