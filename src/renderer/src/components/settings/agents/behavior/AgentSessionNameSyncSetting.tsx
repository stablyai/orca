import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  getAgentSessionNameSyncDescription,
  getAgentSessionNameSyncSearchKeywords,
  getAgentSessionNameSyncTitle
} from './agent-session-name-sync-copy'
import { useTranslate } from '@/i18n/use-translate'

/** The host that runs a tab's agent sends it the rename, so the switch reads and writes that host. */
export function AgentSessionNameSyncSetting({
  settings,
  updateSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const title = getAgentSessionNameSyncTitle(t)
  const description = getAgentSessionNameSyncDescription(t)
  const host = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'syncTabNameToAgentSession',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(host, t)
  })
  const note =
    setting.state === 'error' || !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : setting.state === 'unsupported' || readOnly
        ? getHostSettingUnsupportedNote(host, t)
        : null
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getAgentSessionNameSyncSearchKeywords(t)}
    >
      <SettingsSwitchRow
        label={title}
        description={note ?? description}
        checked={setting.state === 'ready' && setting.value}
        disabled={!hostScope.available || setting.state !== 'ready' || readOnly}
        onChange={(checked) => void update(checked)}
      />
    </SearchableSetting>
  )
}
