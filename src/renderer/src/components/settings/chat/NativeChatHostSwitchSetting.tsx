import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useHostSetting, useSettingsHostLabel } from '../host-scope/use-host-setting'
import { appStoreActions } from '@/store/actions'

/** The host that runs a chat carries this out, so the switch reads and writes the host picked in Settings. */
export function NativeChatHostSwitchSetting({
  settings,
  hostScope,
  settingKey,
  label,
  description,
  ariaLabel
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
  settingKey:
    | 'nativeChatResumeWorkOnRestart'
    | 'nativeChatAutoContinueAfterUsageLimit'
    | 'nativeChatAgentAutoRestart'
    | 'nativeChatIdleCompaction'
    | 'nativeChatBackgroundCompaction'
    | 'nativeChatClaudeArtifactTool'
  label: string
  description: string
  ariaLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey,
    localSettings: settings,
    // The throwing variant, so a failed local save shows the toast instead of only logging.
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: t(
      'components.settings.nativeChat.usageLimitContinueUpdateFailed',
      "Couldn't update the setting on {{host}}.",
      { host: hostLabel }
    )
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SettingsSwitchRow
      label={label}
      description={
        setting.state === 'unsupported' || readOnly
          ? t(
              'components.settings.nativeChat.usageLimitContinueUnsupported',
              'Update Orca on {{host}} to change this setting there.',
              { host: hostLabel }
            )
          : description
      }
      checked={enabled}
      // A paired web client learns its host's value after load; until then it has none to show.
      disabled={
        setting.state !== 'ready' ||
        readOnly ||
        (hostScope.target.kind === 'local' && settings[settingKey] === undefined)
      }
      ariaLabel={ariaLabel}
      onChange={() => void update(!enabled)}
    />
  )
}
