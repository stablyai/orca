import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { useHostSetting, useSettingsHostLabel } from '../host-scope/use-host-setting'

/** The host that runs a chat carries this out, so the switch reads and writes the host picked in Settings. */
export function NativeChatHostSwitchSetting({
  settings,
  hostScope,
  settingKey,
  label,
  description,
  ariaLabel,
  forcedOn = false,
  forcedDescription
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
  settingKey: 'nativeChatAutoContinueAfterUsageLimit' | 'nativeChatIdleCompaction'
  label: string
  description: string
  ariaLabel: string
  /** When another host setting implies this one, show on and disabled with `forcedDescription`. */
  forcedOn?: boolean
  forcedDescription?: string
}): React.JSX.Element {
  const t = useTranslate()
  const updateSettingsOrThrow = useAppStore((state) => state.updateSettingsOrThrow)
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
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
  const enabled = setting.state === 'ready' && (forcedOn || setting.value)
  return (
    <SettingsSwitchRow
      label={label}
      description={
        setting.state === 'unsupported'
          ? t(
              'components.settings.nativeChat.usageLimitContinueUnsupported',
              'Update Orca on {{host}} to change this setting there.',
              { host: hostLabel }
            )
          : forcedOn && setting.state === 'ready' && forcedDescription
            ? forcedDescription
            : description
      }
      checked={enabled}
      // A paired web client learns its host's value after load; until then it has none to show.
      disabled={
        forcedOn ||
        setting.state !== 'ready' ||
        !hostScope.available ||
        (hostScope.target.kind === 'local' && settings[settingKey] === undefined)
      }
      ariaLabel={ariaLabel}
      onChange={() => void update(!enabled)}
    />
  )
}
