import { formatKeybinding } from '../../../../shared/keybindings/formatting'
import {
  NATIVE_CHAT_SEND_BINDINGS,
  type NativeChatSendShortcut
} from '../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { getShortcutPlatform } from './shortcut-platform'

export function getNativeChatSendShortcutLabel(
  shortcut: NativeChatSendShortcut,
  sends: 'send' | 'alternate' = 'send'
): string {
  const platform = getShortcutPlatform()
  return formatKeybinding(NATIVE_CHAT_SEND_BINDINGS[shortcut][sends], platform).join(
    platform === 'darwin' ? ' ' : '+'
  )
}
