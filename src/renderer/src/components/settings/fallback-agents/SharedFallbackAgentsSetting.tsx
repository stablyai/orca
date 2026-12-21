// The shared fallback-agent list; the host that runs a chat moves it, so it lives on that host.
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeFallbackAgentList } from '../../../../../shared/settings/shared-fallback-agents'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { FallbackAgentListEditor } from './FallbackAgentListEditor'
import { usePendingSettingValue } from './use-pending-setting-value'

export function SharedFallbackAgentsSetting({
  settings,
  hostScope,
  title,
  description
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
  title: string
  description: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update, readOnly } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'sharedFallbackAgents',
    localSettings: settings,
    // The throwing variant, so a failed local save shows the toast instead of only logging.
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const ready = setting.state === 'ready' && !readOnly && hostScope.available
  const [list, editList] = usePendingSettingValue(
    setting.state === 'ready' ? normalizeFallbackAgentList(setting.value) : [],
    update
  )
  return (
    <SettingsRow
      alignTop
      setting="sharedFallbackAgents"
      label={title}
      description={
        setting.state === 'unsupported' ? getHostSettingUnsupportedNote(hostLabel, t) : description
      }
      control={null}
      note={
        <div className="pt-1.5">
          <FallbackAgentListEditor
            label={title}
            value={list}
            disabled={!ready}
            onChange={editList}
          />
        </div>
      }
    />
  )
}
