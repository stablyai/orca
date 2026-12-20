import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  getNativeChatSendShortcutLabel,
  nativeChatSendShortcut,
  type NativeChatSendShortcut
} from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

export function NativeChatSendShortcutSetting({
  settings,
  updateSettings,
  title
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  title: string
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const descriptionId = `${labelId}-description`
  const platform = getShortcutPlatform()
  const modEnterLabel = getNativeChatSendShortcutLabel('mod-enter', platform)
  const value = nativeChatSendShortcut(settings)
  const description = t(
    'components.settings.nativeChat.sendShortcutCopy',
    'Choose which key sends a message. When set to {{shortcut}}, plain Enter inserts a new line.',
    { shortcut: modEnterLabel }
  )
  return (
    <SettingsRow
      label={title}
      labelId={labelId}
      description={description}
      descriptionId={descriptionId}
      control={
        <SettingsSegmentedControl<NativeChatSendShortcut>
          value={value}
          onChange={(nextValue) => {
            if (nextValue !== value) {
              updateSettings({ nativeChatSendShortcut: nextValue })
            }
          }}
          ariaLabelledBy={labelId}
          ariaDescribedBy={descriptionId}
          size="sm"
          options={[
            {
              value: 'enter',
              label: t('components.settings.nativeChat.sendShortcutEnter', 'Enter')
            },
            {
              value: 'mod-enter',
              label: modEnterLabel,
              ariaLabel:
                platform === 'darwin'
                  ? t(
                      'components.settings.nativeChat.sendShortcutCommandEnterAria',
                      'Command plus Enter'
                    )
                  : t(
                      'components.settings.nativeChat.sendShortcutCtrlEnterAria',
                      'Control plus Enter'
                    )
            }
          ]}
        />
      }
    />
  )
}
