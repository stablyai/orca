import { formatKeybinding } from '../../../../shared/keybindings/formatting'
import {
  NATIVE_CHAT_SEND_BINDINGS,
  type NativeChatSendShortcut
} from '../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { getShortcutPlatform } from './shortcut-platform'

type Sends = 'send' | 'alternate'

export function getNativeChatSendShortcutKeys(
  shortcut: NativeChatSendShortcut,
  sends: Sends
): string[] {
  const platform = getShortcutPlatform()
  const keys = formatKeybinding(NATIVE_CHAT_SEND_BINDINGS[shortcut][sends], platform)
  // Off macOS, spell Shift out like the other modifiers.
  return platform === 'darwin' ? keys : keys.map((key) => (key === '⇧' ? 'Shift' : key))
}

export function getNativeChatSendShortcutLabel(
  shortcut: NativeChatSendShortcut,
  sends: Sends = 'send'
): string {
  return getNativeChatSendShortcutKeys(shortcut, sends).join(
    getShortcutPlatform() === 'darwin' ? ' ' : '+'
  )
}

/** The key held with Enter to send, or undefined where Enter alone sends. */
export function getNativeChatSendModifierLabel(
  shortcut: NativeChatSendShortcut
): string | undefined {
  return shortcut === 'enter' ? undefined : getNativeChatSendShortcutKeys(shortcut, 'send')[0]
}
