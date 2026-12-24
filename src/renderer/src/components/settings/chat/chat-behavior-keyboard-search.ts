import { translate } from '@/i18n/i18n'
import { getNativeChatSendShortcutLabel } from '@/lib/keyboard/native-chat-send-shortcut-label'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getChatBehaviorKeyboardEntries() {
  return {
    sendShortcut: {
      targetSectionId: 'chat-send-shortcut',
      title: translate('components.settings.nativeChat.sendShortcutTitle', 'Send messages with'),
      description: translate(
        'components.settings.nativeChat.sendShortcutCopy',
        'Choose {{shortcut}} or {{shiftShortcut}} to add new lines with Enter.',
        {
          shortcut: getNativeChatSendShortcutLabel('mod-enter'),
          shiftShortcut: getNativeChatSendShortcutLabel('shift-enter')
        }
      ),
      keywords: [
        ...translateSearchKeyword(
          'components.settings.nativeChat.sendShortcutSearchNewLine',
          'new line',
          { aliases: ['newline', 'enter', 'return', 'cmd+enter', 'ctrl+enter', 'shift+enter'] }
        ),
        ...translateSearchKeyword(
          'components.settings.nativeChat.sendShortcutSearchShortcut',
          'keyboard shortcut'
        )
      ]
    },
    escapeToStop: {
      targetSectionId: 'chat-escape-to-stop',
      title: translate('components.settings.nativeChat.escapeToStopTitle', 'Escape while working'),
      description: translate(
        'components.settings.nativeChat.escapeToStopCopy',
        'Choose what pressing Esc in the chat box does while the agent is working. Esc still closes pickers and menus, and the Stop button always stops.'
      ),
      keywords: [
        ...translateSearchKeyword(
          'components.settings.nativeChat.escapeToStopSearchEscape',
          'escape',
          { aliases: ['esc'] }
        ),
        ...translateSearchKeyword('components.settings.nativeChat.escapeToStopSearchStop', 'stop', {
          aliases: ['interrupt', 'cancel']
        }),
        ...translateSearchKeyword(
          'components.settings.nativeChat.escapeToStopSearchTwice',
          'press twice',
          { aliases: ['double', 'confirm'] }
        ),
        ...translateSearchKeyword(
          'components.settings.nativeChat.escapeToStopSearchNothing',
          'do nothing',
          { aliases: ['disable', 'ignore'] }
        )
      ]
    }
  }
}
