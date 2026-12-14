import {
  COMFORTABLE_NATIVE_CHAT_WIDTH,
  MAX_NATIVE_CHAT_WIDE_WIDTH,
  MIN_NATIVE_CHAT_WIDE_WIDTH,
  NATIVE_CHAT_WIDTH_STEP,
  normalizeNativeChatAppearanceSettings,
  resolveNativeChatAppearanceSettings,
  type NativeChatAppearanceSettings
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingInput, KeybindingOverrides } from '../../../../../shared/keybindings/types'
import { writeNativeChatAppearance } from './native-chat-appearance-write'

export type ChatWidthDirection = 'widen' | 'narrow'

export function stepNativeChatWidth(
  appearance: NativeChatAppearanceSettings | undefined,
  direction: ChatWidthDirection,
  currentWidthPx?: number | null
): NativeChatAppearanceSettings | undefined {
  const { width, wideWidth } = resolveNativeChatAppearanceSettings(appearance)
  const delta = direction === 'widen' ? NATIVE_CHAT_WIDTH_STEP : -NATIVE_CHAT_WIDTH_STEP
  if (width === 'full') {
    if (direction === 'widen') {
      return normalizeNativeChatAppearanceSettings(appearance)
    }
    const base =
      typeof currentWidthPx === 'number' && Number.isFinite(currentWidthPx) && currentWidthPx > 0
        ? Math.min(MAX_NATIVE_CHAT_WIDE_WIDTH, Math.round(currentWidthPx))
        : wideWidth
    return normalizeNativeChatAppearanceSettings({
      ...appearance,
      width: 'wide',
      wideWidth: Math.max(MIN_NATIVE_CHAT_WIDE_WIDTH, base + delta)
    })
  }
  const base = width === 'wide' ? wideWidth : COMFORTABLE_NATIVE_CHAT_WIDTH
  return normalizeNativeChatAppearanceSettings({
    ...appearance,
    width: 'wide',
    wideWidth: base + delta
  })
}

export function chatWidthDirectionForEvent(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): ChatWidthDirection | null {
  if (keybindingMatchesAction('chat.widen', input, platform, keybindings, { context: 'app' })) {
    return 'widen'
  }
  if (keybindingMatchesAction('chat.narrow', input, platform, keybindings, { context: 'app' })) {
    return 'narrow'
  }
  return null
}

export function writeNativeChatWidth(
  direction: ChatWidthDirection,
  currentWidthPx?: number | null
): Promise<void> {
  return writeNativeChatAppearance((current) =>
    stepNativeChatWidth(current, direction, currentWidthPx)
  )
}
