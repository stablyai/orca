import { translate } from '@/i18n/i18n'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { getNativeChatSendShortcutLabel } from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getChatBehaviorSendShortcutEntries() {
  return {
    sendShortcut: {
      targetSectionId: 'chat-send-shortcut',
      title: translate('components.settings.nativeChat.sendShortcutTitle', 'Send messages with'),
      description: translate(
        'components.settings.nativeChat.sendShortcutCopy',
        'Choose which key sends a message. When set to {{shortcut}}, plain Enter inserts a new line.',
        { shortcut: getNativeChatSendShortcutLabel('mod-enter', getShortcutPlatform()) }
      ),
      keywords: [
        ...translateSearchKeyword(
          'components.settings.nativeChat.sendShortcutSearchShortcut',
          'shortcut',
          {
            aliases: [
              'enter',
              'return',
              'ctrl+enter',
              'cmd+enter',
              'command+enter',
              '⌘+enter',
              'shift+enter',
              'ime'
            ]
          }
        ),
        ...translateSearchKeyword(
          'components.settings.nativeChat.sendShortcutSearchNewline',
          'newline'
        ),
        ...translateSearchKeyword(
          'components.settings.nativeChat.sendShortcutSearchLineBreak',
          'line break'
        ),
        ...translateSearchKeyword(
          'components.settings.nativeChat.sendShortcutSearchSubmit',
          'submit'
        )
      ]
    }
  }
}
