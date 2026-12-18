import {
  keybindingMatchesAction,
  keybindingRunsInTextField
} from '../../../../shared/keybindings/matching'
import type { KeybindingActionId } from '../../../../shared/keybindings/types'
import {
  isEditableTarget,
  isNativeChatPaneTarget,
  isNativeChatPromptTarget
} from '../text-input/focus/editable-target'
import { getShortcutPlatform } from './shortcut-platform'
import {
  nativeChatPromptClaimsShortcut,
  textInputOwnsComposition
} from '../../../../shared/keybindings/text-input-shortcut-policy'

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

export function fileSearchClaimsTextKey(event: TextKeyEvent): boolean {
  if (!isEditableTarget(event.target)) {
    return false
  }
  if (
    !(event.target instanceof HTMLInputElement) ||
    !event.target.hasAttribute('data-file-search-input')
  ) {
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
  if (
    (!isMac && key === 'insert') ||
    (!event.altKey && physicalLetter && ['a', 'c', 'v', 'x', 'z', 'y'].includes(physicalLetter))
  ) {
    return true
  }
  // Keep selection, clipboard, undo and word movement with the input.
  if (key && ['arrowleft', 'arrowright', 'home', 'end', 'backspace', 'delete'].includes(key)) {
    return true
  }
  if (!event.altKey && key && ['a', 'c', 'v', 'x', 'z', 'y'].includes(key)) {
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

export function textFieldClaimsSplitFocus(
  event: KeyboardEvent,
  action: KeybindingActionId,
  platform: NodeJS.Platform
): boolean {
  if (textInputOwnsComposition(event)) {
    return true
  }
  const target = event.target
  const monacoInput =
    target instanceof Element &&
    target.matches('.monaco-editor :is(.inputarea, .native-edit-context)')
  if (!monacoInput && !isEditableTarget(target)) {
    return false
  }
  // Keep custom editing keys with the field. The default arrows still leave the workspace editor and composer.
  const workspaceInput =
    monacoInput || (isNativeChatPromptTarget(target) && isNativeChatPaneTarget(target))
  return !workspaceInput || !keybindingMatchesAction(action, event, platform)
}
