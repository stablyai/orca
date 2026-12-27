import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  isCodexSharedServerWarningEnabled,
  isCodexTerminalServerIsolationEnabled
} from '../../../../../../shared/agent-launch/startup/codex-terminal-server-isolation'
import { CODEX_TERMINAL_SERVER_ISOLATION_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import {
  getCodexSharedServerWarningDescription,
  getCodexSharedServerWarningTitle,
  getCodexTerminalServerIsolationDescription,
  getCodexTerminalServerIsolationSearchKeywords,
  getCodexTerminalServerIsolationTitle
} from './codex-terminal-server-isolation-copy'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type CodexTerminalServerIsolationSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
}

export function CodexTerminalServerIsolationSetting({
  settings,
  updateSettings,
  hostScope
}: CodexTerminalServerIsolationSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = getCodexTerminalServerIsolationTitle(t)
  const description = getCodexTerminalServerIsolationDescription(t)
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'codexTerminalServerIsolation',
    localSettings: settings,
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SearchableSetting
      id={CODEX_TERMINAL_SERVER_ISOLATION_SETTINGS_TARGET_ID}
      title={title}
      description={description}
      keywords={getCodexTerminalServerIsolationSearchKeywords(t)}
      // Two independent switches share one search unit, so split them like separate rows.
      className="divide-y divide-border"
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
      {/* With isolation off, sharing is intentional and needs no warning control. */}
      {isCodexTerminalServerIsolationEnabled(settings) ? (
        <SettingsSwitchRow
          setting="codexSharedServerWarning"
          label={getCodexSharedServerWarningTitle(t)}
          description={getCodexSharedServerWarningDescription(t)}
          checked={isCodexSharedServerWarningEnabled(settings)}
          onChange={() =>
            void updateSettings({
              codexSharedServerWarning: !isCodexSharedServerWarningEnabled(settings)
            })
          }
        />
      ) : null}
    </SearchableSetting>
  )
}
