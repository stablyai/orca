import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import { usePickedSettingsHostName } from '../../host-scope/setting-scope-label'
import { getLocalExecutionHostLabel } from '../../../../../../shared/execution-host/execution-host'
import type { HostSettings } from '../../host-scope/host-settings-read'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../../host-scope/use-host-setting'

/** One on/off agent setting of the picked host, as the props its row needs. */
export function useAgentHostSwitch(args: {
  settingKey: 'agentStatusHooksEnabled' | 'claudeSubagentNavigationEnabled'
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
  description: string
  onReply?: (reply: HostSettings) => void
}): { checked: boolean; disabled: boolean; description: string; onChange: () => Promise<void> } {
  const { settingKey, settings, updateSettings, hostScope, description } = args
  const t = useTranslate()
  const hostLabel = usePickedSettingsHostName() ?? getLocalExecutionHostLabel()
  // `readOnly` is ignored: hosts accepted both keys before they listed them in `hostSettingWrites`.
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t),
    onReply: args.onReply
  })
  const checked = setting.state === 'ready' ? setting.value : true
  return {
    checked,
    disabled: setting.state !== 'ready' || !hostScope.available,
    description:
      setting.state === 'error'
        ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
        : setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : description,
    onChange: () => update(!checked)
  }
}
