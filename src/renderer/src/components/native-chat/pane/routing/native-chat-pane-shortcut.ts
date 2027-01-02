import type { ChatPaneCommand } from './chat-pane-navigation'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { hasModifier } from '#shared/keybindings/parser'
import { keybindingMatchesAction, keybindingMatchesInput } from '#shared/keybindings/matching'
import {
  shortcutProducesText,
  textInputOwnsComposition,
  type TextShortcutInput
} from '#shared/keybindings/text-input-shortcut-policy'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatContextMenuActions } from '../actions/use-native-chat-context-menu'

export type NativeChatSplitDirection = 'right' | 'down'
export type NativeChatPaneShortcut = NativeChatSplitDirection | 'equalize' | ChatPaneCommand

const paneShortcuts = [
  ['terminal.splitRight', 'right'],
  ['terminal.splitDown', 'down'],
  ['terminal.equalizePaneSizes', 'equalize'],
  ['terminal.expandPane', 'expand'],
  ['terminal.focusNextPane', 'next'],
  ['terminal.focusPreviousPane', 'previous'],
  ['chat.moveEarlier', 'moveEarlier'],
  ['chat.moveLater', 'moveLater']
] as const

type NativeChatTerminalPaneShortcutActions = Pick<
  NativeChatContextMenuActions,
  'onSplitRight' | 'onSplitDown' | 'canEqualizePaneSizes' | 'onEqualizePaneSizes' | 'expansion'
>
type NativeChatPaneShortcutInput = TextShortcutInput & {
  target?: EventTarget | null
  nativeEvent?: TextShortcutInput
}

/** The Steer button's chord stays with the message box while a queued message can be sent with it. */
export function composerOwnsSteerChord(
  event: KeyboardEvent,
  composer: NativeChatComposerHandle | null,
  platform: NodeJS.Platform
): boolean {
  return (
    composer?.steersQueuedHead?.() === true &&
    event.target instanceof Node &&
    composer.contains(event.target) &&
    keybindingMatchesInput('Mod+Shift+Enter', event, platform)
  )
}

export function matchNativeChatPaneShortcut(
  input: NativeChatPaneShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides
): NativeChatPaneShortcut | null {
  const compositionInput = input.nativeEvent ?? input
  const typing =
    compositionInput.key?.length === 1 &&
    !hasModifier(compositionInput, 'meta') &&
    !hasModifier(compositionInput, 'control') &&
    !hasModifier(compositionInput, 'alt')
  if (
    textInputOwnsComposition(compositionInput) ||
    ((typing || shortcutProducesText(compositionInput, platform)) &&
      isEditableTarget(input.target ?? null))
  ) {
    return null
  }
  for (const [action, command] of paneShortcuts) {
    if (keybindingMatchesAction(action, input, platform, keybindings)) {
      return command
    }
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
  } else if (shortcut === 'expand' && actions.expansion) {
    actions.expansion.toggle()
  } else if (shortcut === 'equalize' && actions.canEqualizePaneSizes) {
    actions.onEqualizePaneSizes()
  } else {
    // The terminal keyboard handler owns focus between terminal leaves.
    return false
  }
  return true
}
