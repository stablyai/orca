import {
  DEFAULT_NATIVE_CHAT_FONT_SIZE,
  normalizeNativeChatAppearanceSettings,
  resolveNativeChatAppearanceSettings,
  type NativeChatAppearanceSettings
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingInput, KeybindingOverrides } from '#shared/keybindings/types'

export function nativeChatFontSizeToPercent(fontSize: number): number {
  return Math.round((fontSize / DEFAULT_NATIVE_CHAT_FONT_SIZE) * 100)
}

/** Why: Match terminal interface locks chat text to the terminal size, so the zoom chord falls through to UI zoom. */
export function nativeChatOwnsFontZoom(
  appearance: NativeChatAppearanceSettings | undefined
): boolean {
  return appearance?.matchTerminalInterface !== true
}

export function chatFontSizeForAction(
  appearance: NativeChatAppearanceSettings | undefined,
  action: Exclude<ChatFontSizeAction, null>
): NativeChatAppearanceSettings | undefined {
  if (!nativeChatOwnsFontZoom(appearance)) {
    return appearance
  }
  const { fontSize } = resolveNativeChatAppearanceSettings(appearance)
  return normalizeNativeChatAppearanceSettings({
    ...appearance,
    fontSize: action === 'reset' ? undefined : fontSize + (action === 'increase' ? 1 : -1)
  })
}

export type ChatFontSizeAction = 'increase' | 'decrease' | 'reset' | null

export function chatFontSizeActionForEvent(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): ChatFontSizeAction {
  if (keybindingMatchesAction('zoom.in', input, platform, keybindings, { context: 'app' })) {
    return 'increase'
  }
  if (keybindingMatchesAction('zoom.out', input, platform, keybindings, { context: 'app' })) {
    return 'decrease'
  }
  return keybindingMatchesAction('zoom.reset', input, platform, keybindings, { context: 'app' })
    ? 'reset'
    : null
}
