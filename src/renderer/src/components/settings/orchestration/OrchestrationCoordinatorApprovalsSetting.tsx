import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import {
  getCoordinatorApprovalsDescription,
  getCoordinatorApprovalsTitle
} from './coordinator-approvals-copy'
import { useTranslate } from '../../../i18n/use-translate'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

type OrchestrationCoordinatorApprovalsSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  /** The host that runs the workers: its own setting decides whether an agent may allow a prompt. */
  hostScope: SettingsHostScope
}

export function OrchestrationCoordinatorApprovalsSetting({
  settings,
  updateSettings,
  hostScope
}: OrchestrationCoordinatorApprovalsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'orchestrationCoordinatorApprovalsEnabled',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SettingsSwitchRow
      label={getCoordinatorApprovalsTitle(t)}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : getCoordinatorApprovalsDescription(t)
      }
      checked={enabled}
      disabled={setting.state !== 'ready' || !hostScope.available}
      ariaLabel={getCoordinatorApprovalsTitle(t)}
      onChange={() => {
        void update(!enabled)
      }}
    />
  )
}
