import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../host-scope/use-host-setting'

type ChatNameModelSwitchProps = {
  owner: SettingsHostScope['target']
  available: boolean
  hostLabel: string
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

/** Names each chat with its own model instead of the Chat name model. */
export function ChatNameModelSwitch({
  owner,
  available,
  hostLabel,
  settings,
  updateSettings
}: ChatNameModelSwitchProps): React.JSX.Element {
  const t = useTranslate()
  const { setting, readOnly, update } = useHostSetting({
    owner,
    available,
    settingKey: 'nativeChatNameUsesChatModel',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const checked = setting.state === 'ready' && setting.value
  return (
    <SettingsSwitchRow
      label={t('settings.chat.names.sameModelAsChat', 'Use the same model as the chat')}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : t(
              'settings.chat.names.sameModelAsChatDescription',
              'Names each chat with the model it is using. A chat with no model picked uses the one chosen below.'
            )
      }
      checked={checked}
      disabled={!available || setting.state !== 'ready' || readOnly}
      onChange={() => void update(!checked)}
    />
  )
}
