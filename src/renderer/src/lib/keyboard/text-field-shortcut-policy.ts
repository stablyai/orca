import { keybindingRunsInTextField } from '#shared/keybindings/matching'
import type { KeybindingActionId, KeybindingInput } from '#shared/keybindings/types'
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
  doubleTapModifier?: KeybindingInput['doubleTapModifier']
  getModifierState?: (key: string) => boolean
}

export function fileSearchClaimsTextKey(event: TextKeyEvent): boolean {
  if (!isEditableTarget(event.target)) {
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
  actionId?: KeybindingActionId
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
  return !actionId || !keybindingRunsInTextField(actionId, event, platform)
}

/** Plain inputs own typing and editing chords; unrelated modifier plugin chords still run. */
export function textFieldClaimsPluginShortcut(event: TextKeyEvent): boolean {
  if (!isEditableTarget(event.target)) {
    return false
  }
  const platform = getShortcutPlatform()
  if (isNativeChatPromptTarget(event.target)) {
    return nativeChatPromptClaimsShortcut(
      event,
      platform,
      undefined,
      isNativeChatPaneTarget(event.target)
    )
  }
  // Keep rich/code editors (contenteditable, textarea, Monaco) owning formatting and save chords.
  if (
    !(event.target instanceof HTMLInputElement) ||
    event.target.closest('.monaco-editor') !== null
  ) {
    return true
  }
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.doubleTapModifier) {
    return true
  }
  return nativeChatPromptClaimsShortcut(event, platform, undefined, false)
}
