import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition,
  type TextShortcutInput
} from '#shared/keybindings/text-input-shortcut-policy'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { NativeChatContextMenuActions } from '../actions/use-native-chat-context-menu'

export type NativeChatSplitDirection = 'right' | 'down'
export type NativeChatPaneShortcut = NativeChatSplitDirection | 'equalize'

export function matchesBotSettingsShortcut(
  event: KeyboardEvent,
  root: HTMLElement,
  keybindings: KeybindingOverrides
): boolean {
  const action = 'bot.openSettings'
  return Boolean(
    keybindings[action]?.length &&
    !event.defaultPrevented &&
    !isImeOwnedKeyboardEvent(event) &&
    !textInputOwnsComposition(event) &&
    keybindingMatchesAction(action, event, getShortcutPlatform(), keybindings) &&
    !textFieldClaimsActionKey(event, action) &&
    // Portaled dialogs and nested conversations also bubble through the parent chat in React.
    event.target instanceof Element &&
    event.target.closest('[data-native-chat-root]') === root &&
    !root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`) &&
    !hasVisibleOverlay()
  )
}

type NativeChatTerminalPaneShortcutActions = Pick<
  NativeChatContextMenuActions,
  'onSplitRight' | 'onSplitDown' | 'canEqualizePaneSizes' | 'onEqualizePaneSizes'
>
type NativeChatPaneShortcutInput = TextShortcutInput & {
  target?: EventTarget | null
  nativeEvent?: TextShortcutInput
}
export function matchNativeChatPaneShortcut(
  input: NativeChatPaneShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides
): NativeChatPaneShortcut | null {
  const compositionInput = input.nativeEvent ?? input
  if (
    textInputOwnsComposition(compositionInput) ||
    (shortcutProducesText(compositionInput, platform) && isEditableTarget(input.target ?? null))
  ) {
    return null
  }
  if (keybindingMatchesAction('terminal.splitRight', input, platform, keybindings)) {
    return 'right'
  }
  if (keybindingMatchesAction('terminal.splitDown', input, platform, keybindings)) {
    return 'down'
  }
  if (keybindingMatchesAction('terminal.equalizePaneSizes', input, platform, keybindings)) {
    return 'equalize'
  }
  return null
}

export function runNativeChatTerminalPaneShortcut(
  shortcut: NativeChatPaneShortcut,
  actions: NativeChatTerminalPaneShortcutActions
): boolean {
  if (shortcut === 'right') {
    actions.onSplitRight()
  } else if (shortcut === 'down') {
    actions.onSplitDown()
  } else if (actions.canEqualizePaneSizes) {
    actions.onEqualizePaneSizes()
  } else {
    // A lone or expanded pane can't equalize, so leave the key for the composer.
    return false
  }
  return true
}
