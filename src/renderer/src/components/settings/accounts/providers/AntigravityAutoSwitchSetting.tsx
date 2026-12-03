import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'

/** Host-owned toggle for automatic Antigravity account rotation when a chat hits a usage limit. */
export function AntigravityAutoSwitchSetting({
  owner
}: {
  owner: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const localSettings = useAppStore((state) => state.settings)
  const updateSettingsOrThrow = useAppStore((state) => state.updateSettingsOrThrow)
  const hostLabel = useSettingsHostLabel(owner)
  const { setting, update } = useHostSetting({
    owner,
    settingKey: 'antigravityAutoSwitchAccountOnUsageLimit',
    localSettings: localSettings ?? {},
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const enabled = setting.state === 'ready' && setting.value
  return (
    <SettingsSwitchRow
      label={t('accounts.antigravity.autoSwitchTitle', 'Auto-switch account on usage limit')}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : t(
              'accounts.antigravity.autoSwitchDescription',
              'Automatically switch to another saved Google account when a chat hits a usage limit so it can continue.'
            )
      }
      checked={enabled}
      disabled={setting.state !== 'ready'}
      ariaLabel={t(
        'accounts.antigravity.autoSwitchAriaLabel',
        'Toggle automatic Antigravity account switching on usage limit'
      )}
      onChange={() => void update(!enabled)}
    />
  )
}
