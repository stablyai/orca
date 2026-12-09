import type React from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import {
  DEFAULT_NATIVE_CHAT_SEND_SHORTCUT,
  NATIVE_CHAT_SEND_SHORTCUT_OPTIONS
} from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import {
  nativeChatSendShortcutKeys,
  nativeChatSendShortcutLabel
} from './native-chat-send-shortcut-label'

export function NativeChatSendShortcutGroup(): React.JSX.Element {
  const t = useTranslate()
  const updateSettings = useAppStore((state) => state.updateSettings)
  const sendShortcut = useAppStore(
    (state) => state.settings?.nativeChatSendShortcut ?? DEFAULT_NATIVE_CHAT_SEND_SHORTCUT
  )
  const title = t('components.settings.nativeChat.sendMessageShortcutTitle', 'Send message')
  return (
    <SettingsGroup
      title={t('components.settings.nativeChat.messageInputGroupTitle', 'Message input')}
      description={t(
        'components.settings.nativeChat.messageInputGroupCopy',
        'How the chat message box sends and breaks lines.'
      )}
    >
      <SettingsRow
        label={title}
        description={t(
          'components.settings.nativeChat.sendMessageShortcutCopy',
          'Shift+Enter always starts a new line. Picking a chord leaves plain Enter to break the line.'
        )}
        control={
          <SettingsSegmentedControl
            ariaLabel={title}
            value={sendShortcut}
            onChange={(shortcut) => void updateSettings({ nativeChatSendShortcut: shortcut })}
            options={NATIVE_CHAT_SEND_SHORTCUT_OPTIONS.map((shortcut) => ({
              value: shortcut,
              ariaLabel: nativeChatSendShortcutLabel(shortcut),
              label: <ShortcutKeyCombo keys={nativeChatSendShortcutKeys(shortcut)} size="compact" />
            }))}
          />
        }
      />
    </SettingsGroup>
  )
}
