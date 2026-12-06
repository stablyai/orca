import { translate } from '../../../../i18n/i18n'
import type { Translate } from '../../../../i18n/use-translate'
import { formatKeybinding } from '../../../../../../shared/keybindings/formatting'
import {
  nativeChatLineBreakBinding,
  nativeChatSendShortcutBinding,
  type NativeChatSendShortcut
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'

function keyLabel(
  binding: 'Alt+Enter' | 'Enter' | 'Mod+Enter' | 'Shift+Enter',
  platform: NodeJS.Platform
): string {
  return formatKeybinding(binding, platform).join(platform === 'darwin' ? ' ' : '+')
}

/** Which keys the message box answers right now, in the user's own words. */
export function nativeChatComposerShortcutHint(
  sendShortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform,
  t: Translate = translate
): string {
  return t(
    'components.native-chat.composer.emptyShortcutHint',
    '{{sendShortcut}} to send, {{lineBreakShortcut}} for a new line',
    {
      sendShortcut: keyLabel(nativeChatSendShortcutBinding(sendShortcut), platform),
      lineBreakShortcut: keyLabel(nativeChatLineBreakBinding(sendShortcut), platform)
    }
  )
}
