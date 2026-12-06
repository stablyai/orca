import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { formatKeybinding } from '../../../../../shared/keybindings/formatting'
import { nativeChatSendShortcutBinding } from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { NativeChatSendShortcut } from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'

/** The send key's caps, spelled the way the shortcuts page spells every chord. */
export function nativeChatSendShortcutKeys(shortcut: NativeChatSendShortcut): string[] {
  return formatKeybinding(nativeChatSendShortcutBinding(shortcut), getShortcutPlatform())
}

/** Spoken in words, so a screen reader says Ctrl rather than an unlabelled glyph. */
export function nativeChatSendShortcutLabel(shortcut: NativeChatSendShortcut): string {
  return nativeChatSendShortcutKeys(shortcut).join(getShortcutPlatform() === 'darwin' ? ' ' : '+')
}
