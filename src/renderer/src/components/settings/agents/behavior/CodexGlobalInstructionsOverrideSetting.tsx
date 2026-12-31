import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { appStoreActions } from '@/store/actions'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  getCodexGlobalInstructionsOverrideDescription,
  getCodexGlobalInstructionsOverrideSearchKeywords,
  getCodexGlobalInstructionsOverrideTitle
} from './codex-global-instructions-override-copy'

export function CodexGlobalInstructionsOverrideSetting({
  settings,
  hostScope
}: {
  settings: GlobalSettings
  /** The host whose Codex launches verify the global AGENTS.override.md file. */
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const title = getCodexGlobalInstructionsOverrideTitle(t)
  const description = getCodexGlobalInstructionsOverrideDescription(t)
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'codexRequireGlobalInstructionsOverride',
    localSettings: settings,
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SearchableSetting
      id="codex-global-instructions-override"
      title={title}
      description={description}
      keywords={getCodexGlobalInstructionsOverrideSearchKeywords(t)}
    >
      <SettingsSwitchRow
        label={title}
        description={
          setting.state === 'unsupported' || readOnly
            ? getHostSettingUnsupportedNote(hostLabel, t)
            : description
        }
        checked={enabled}
        disabled={setting.state !== 'ready' || readOnly}
        onChange={() => void update(!enabled)}
      />
    </SearchableSetting>
  )
}
