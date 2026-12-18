import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  nativeChatClaudeRemoteControl,
  type NativeChatClaudeRemoteControl
} from '../../../../../shared/native-chat/settings/native-chat-claude-remote-control'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

type ClaudeRemoteControlSettingRowProps = {
  title: string
  description: string
  value: GlobalSettings['nativeChatClaudeRemoteControl']
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ClaudeRemoteControlSettingRow({
  title,
  description,
  value,
  updateSettings
}: ClaudeRemoteControlSettingRowProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsRow
      label={title}
      description={description}
      alignTop
      control={
        <SettingsSegmentedControl<NativeChatClaudeRemoteControl>
          ariaLabel={title}
          value={nativeChatClaudeRemoteControl(value)}
          onChange={(next) => updateSettings({ nativeChatClaudeRemoteControl: next })}
          options={[
            {
              value: 'claude-code',
              label: t('components.settings.nativeChat.claudeRemoteControlFollow', 'Claude Code')
            },
            { value: 'on', label: t('components.settings.nativeChat.claudeRemoteControlOn', 'On') },
            {
              value: 'off',
              label: t('components.settings.nativeChat.claudeRemoteControlOff', 'Off')
            }
          ]}
        />
      }
    />
  )
}
