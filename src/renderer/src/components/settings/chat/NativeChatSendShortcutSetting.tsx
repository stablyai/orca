import { useId } from 'react'
import { getNativeChatSendShortcutLabel } from '@/lib/keyboard/native-chat-send-shortcut-label'
import {
  nativeChatSendShortcut,
  type NativeChatSendShortcut
} from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

const CHOICES: readonly NativeChatSendShortcut[] = ['enter', 'mod-enter', 'shift-enter']

export function NativeChatSendShortcutSetting({
  settings,
  updateSettings,
  title,
  description
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  title: string
  description: string
}): React.JSX.Element {
  const labelId = useId()
  return (
    <SettingsRow
      label={title}
      labelId={labelId}
      description={description}
      control={
        <SettingsSegmentedControl
          size="sm"
          ariaLabelledBy={labelId}
          value={nativeChatSendShortcut(settings)}
          onChange={(value) => updateSettings({ nativeChatSendShortcut: value })}
          options={CHOICES.map((value) => ({
            value,
            label: getNativeChatSendShortcutLabel(value)
          }))}
        />
      }
    />
  )
}
