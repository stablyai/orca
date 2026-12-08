import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import {
  nativeChatPromptClaimsShortcut,
  type TextShortcutInput
} from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'
import type { ReaderPageDirection } from '../../viewport/scroll/native-chat-autoscroll'

export function matchNativeChatPageShortcut(
  input: TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides
): ReaderPageDirection | null {
  for (const [action, direction] of [
    ['chat.scrollPageUp', 'up'],
    ['chat.scrollPageDown', 'down']
  ] as const) {
    if (
      keybindingMatchesAction(action, input, platform, keybindings) &&
      !nativeChatPromptClaimsShortcut(input, platform, action, true)
    ) {
      return direction
    }
  }
  return null
}
