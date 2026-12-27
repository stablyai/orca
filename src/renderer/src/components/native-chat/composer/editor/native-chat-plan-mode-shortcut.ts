import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import { keybindingMatchesAction, keybindingMatchesInput } from '#shared/keybindings/matching'

/** Match a configured chord only where the Codex composer can change the next turn's mode. */
export function handleNativeChatPlanModeShortcut(
  event: ReactKeyboardEvent<HTMLElement>,
  toggle: () => void,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides
): boolean {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    (platform === 'darwin' && keybindingMatchesInput('Mod+V', event, platform)) ||
    !keybindingMatchesAction('chat.toggleCodexPlanMode', event, platform, keybindings)
  ) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) {
    toggle()
  }
  return true
}

export function isNativeChatPlanModeShortcutTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest('[data-native-chat-prompt-editor="true"]') !== null
  )
}
