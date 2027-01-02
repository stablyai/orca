import { keybindingMatchesAction, keybindingRunsInTextField } from '#shared/keybindings/matching'
import type { KeybindingActionId, KeybindingOverrides } from '#shared/keybindings/types'
import {
  isEditableTarget,
  isFileSearchInputTarget,
  isNativeChatPaneTarget,
  isNativeChatPromptTarget
} from '../text-input/focus/editable-target'
import { getShortcutPlatform } from './shortcut-platform'
import {
  nativeChatPromptClaimsShortcut,
  textInputOwnsComposition
} from '#shared/keybindings/text-input-shortcut-policy'

type TextKeyEvent = {
  target: EventTarget | null
  key?: string
  code?: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  isComposing?: boolean
  altGraph?: boolean
  getModifierState?: (key: string) => boolean
}

/** "View all" types into a textarea (`editContext: false`), other code editors into a div. Neither is a text field. */
function isCodeEditorTypingTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.matches('.monaco-editor textarea.inputarea')
}

export function fileSearchClaimsTextKey(event: TextKeyEvent): boolean {
  if (!isEditableTarget(event.target) || isCodeEditorTypingTarget(event.target)) {
    return false
  }
  if (!isFileSearchInputTarget(event.target)) {
    return true
  }
  if (textInputOwnsComposition(event)) {
    return true
  }
  const isMac = getShortcutPlatform() === 'darwin'
  if (event.altKey && isMac && (!event.metaKey || event.ctrlKey)) {
    return true
  }
  const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!modifier) {
    return true
  }
  const key = event.key?.toLowerCase()
  const physicalLetter = event.code?.match(/^Key([A-Z])$/)?.[1]?.toLowerCase()
  if (!isMac && event.altKey && key?.length === 1 && physicalLetter && key !== physicalLetter) {
    return true
  }
  // Only unshifted Ctrl+Y off macOS is redo; Cmd+Y and Ctrl+Shift+Y stay app shortcuts.
  const editingLetters =
    !isMac && !event.shiftKey ? ['a', 'c', 'v', 'x', 'z', 'y'] : ['a', 'c', 'v', 'x', 'z']
  if (
    (!isMac && key === 'insert') ||
    (!event.altKey && physicalLetter && editingLetters.includes(physicalLetter))
  ) {
    return true
  }
  // Keep selection, clipboard, undo and word movement with the input.
  if (key && ['arrowleft', 'arrowright', 'home', 'end', 'backspace', 'delete'].includes(key)) {
    return true
  }
  if (!event.altKey && key && editingLetters.includes(key)) {
    return true
  }
  if ((key === 'arrowup' || key === 'arrowdown') && !event.shiftKey) {
    return true
  }
  return false
}

export function textFieldClaimsActionKey(
  event: TextKeyEvent,
  actionId?: KeybindingActionId,
  overrides?: KeybindingOverrides
): boolean {
  if (isNativeChatPromptTarget(event.target)) {
    return nativeChatPromptClaimsShortcut(
      event,
      getShortcutPlatform(),
      actionId,
      isNativeChatPaneTarget(event.target)
    )
  }
  if (!fileSearchClaimsTextKey(event)) {
    return false
  }
  const platform = getShortcutPlatform()
  // Why: AltGr and Mac Option chords that type a character or dead key stay with the field.
  if (
    event.altGraph ||
    event.getModifierState?.('AltGraph') ||
    (platform === 'darwin' &&
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key?.length === 1 || event.key === 'Dead'))
  ) {
    return true
  }
  if (actionId) {
    return !keybindingRunsInTextField(actionId, event, platform)
  }
  // Why: a plain input owns typing, editing and save keys (PDF form fields save); richer editors also own formatting chords.
  return (
    !(event.target instanceof HTMLInputElement) ||
    nativeChatPromptClaimsShortcut(event, platform) ||
    keybindingMatchesAction('editor.save', event, platform, overrides)
  )
}
