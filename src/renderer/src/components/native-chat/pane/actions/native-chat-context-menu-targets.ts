import { findEditablePrimarySelectionPasteTarget } from '@/lib/clipboard/primary-selection/primary-selection-paste'
import { isMacPlatform } from '../routing/native-chat-shortcut'

/** Marks a region that owns its right-button gesture (e.g. panning a zoomed visual), so the chat menu stays closed. */
export const NATIVE_CHAT_CONTEXT_MENU_EXEMPT_PROPS = {
  'data-native-chat-context-menu-exempt': ''
} as const

export function isNativeChatContextMenuExempt(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest('[data-native-chat-context-menu-exempt]') !== null
  )
}

// Why: only Chromium's own menu for a typing target carries the OS spellchecker's suggestions.
export function opensNativeEditableMenu(target: EventTarget | null): boolean {
  return findEditablePrimarySelectionPasteTarget(target) !== null
}

export function keepSelectionThroughMenuPress(event: React.PointerEvent<HTMLElement>): void {
  // Preserve selection on menu-opening presses; otherwise it collapses before contextmenu fires.
  if (
    (event.button === 2 || (isMacPlatform() && event.ctrlKey)) &&
    !opensNativeEditableMenu(event.target)
  ) {
    event.preventDefault()
  }
}
