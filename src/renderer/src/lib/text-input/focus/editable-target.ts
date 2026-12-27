import { getShortcutPlatform } from '../../keyboard/shortcut-platform'
import { keyTokenFromInput } from '../../../../../shared/keybindings/input-key-identities'

export function isNativeChatPromptTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-native-chat-prompt-editor]') !== null
}

export function isFileSearchInputTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.hasAttribute('data-file-search-input')
}

export function isNativeChatPaneTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-native-chat-root]') !== null
}

// Hidden textareas that stand for terminal, code editor, emulator or streamed-page focus, not a text field the user edits.
export const BROWSER_KEYBOARD_PROXY_SELECTOR = '[data-browser-keyboard-proxy]'
export const CODE_EDITOR_KEYBOARD_PROXY_ATTRIBUTE = 'data-code-editor-keyboard-proxy'
export const INPUT_PROXY_SELECTOR = `.xterm-helper-textarea, [${CODE_EDITOR_KEYBOARD_PROXY_ATTRIBUTE}] textarea.inputarea, [data-emulator-keyboard-proxy], ${BROWSER_KEYBOARD_PROXY_SELECTOR}`

// Share the capture-listener guard so app/onboarding shortcuts cannot hijack active text edits.
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }

  // Input proxies are editable, but global shortcuts must still work in their terminal or device.
  if (target.matches(INPUT_PROXY_SELECTOR)) {
    return false
  }

  if (target.isContentEditable) {
    return true
  }
  return (
    target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !==
    null
  )
}

export function isSelectAllShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'code' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>
): boolean {
  if (event.altKey || event.shiftKey) {
    return false
  }
  const platform = getShortcutPlatform()
  const modifier =
    platform === 'darwin'
      ? Boolean(event.metaKey) && !event.ctrlKey
      : Boolean(event.ctrlKey) && !event.metaKey
  return modifier && keyTokenFromInput(event, platform) === 'A'
}

/** Focus an element and, when it is a textarea, place the caret at the end of its value. */
export function focusAtEnd(node: HTMLElement | null | undefined, options?: FocusOptions): void {
  if (!node) {
    return
  }
  if (options) {
    node.focus(options)
  } else {
    node.focus()
  }
  if (node instanceof HTMLTextAreaElement) {
    const end = node.value.length
    node.setSelectionRange(end, end)
  }
}
