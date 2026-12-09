import type React from 'react'
import { useId } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKEN_CHOICES } from '../../../../../shared/native-chat/settings/native-chat-idle-compaction'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { useTranslate } from '@/i18n/use-translate'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

type NativeChatIdleCompactionMinTokensSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** The host whose idle compaction reads the minimum. */
  hostScope: SettingsHostScope
}

export function NativeChatIdleCompactionMinTokensSetting({
  settings,
  updateSettings,
  hostScope
}: NativeChatIdleCompactionMinTokensSettingProps): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'nativeChatIdleCompactionMinTokens',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const minTokens = setting.state === 'ready' ? setting.value : null
  // Keep a hand-edited value selectable rather than showing a blank trigger.
  const options =
    minTokens === null || NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKEN_CHOICES.includes(minTokens)
      ? NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKEN_CHOICES
      : [minTokens, ...NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKEN_CHOICES]
  return (
    <SettingsRow
      label={t('components.settings.nativeChat.idleCompactionMinTokensTitle', 'Minimum chat size')}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : t(
              'components.settings.nativeChat.idleCompactionMinTokensCopy',
              'Idle chats smaller than this are left alone. Claude Code uses 200k.'
            )
      }
      labelId={labelId}
      control={
        <Select
          value={minTokens === null ? '' : String(minTokens)}
          disabled={minTokens === null || !hostScope.available}
          onValueChange={(value) => void update(Number(value))}
        >
          <SelectTrigger size="sm" className="min-w-32" aria-labelledby={labelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {t(
                  'components.settings.nativeChat.idleCompactionMinTokensChoice',
                  '{{size}} tokens',
                  { size: formatContextTokenCount(choice) }
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
