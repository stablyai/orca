import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  shortcutProducesText,
  textInputOwnsComposition
} from '../../../../../shared/keybindings/text-input-shortcut-policy'

type RemoteBrowserKeyboardEvent = {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export function getRemoteBrowserKeypressKey(event: RemoteBrowserKeyboardEvent): string | null {
  if (event.key.length === 1) {
    return event.key === ' ' ? 'Space' : event.key
  }
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return null
  }
  const supported = new Set([
    'Enter',
    'Backspace',
    'Delete',
    'Tab',
    'Escape',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
    'PageUp',
    'PageDown'
  ])
  return supported.has(event.key) ? event.key : null
}

export function getRemoteBrowserKeyboardShortcut(event: RemoteBrowserKeyboardEvent): string | null {
  if (event.key === ' ' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    return 'Shift+Space'
  }
  const modifiers: string[] = []
  if (event.metaKey) {
    modifiers.push('Meta')
  }
  if (event.ctrlKey) {
    modifiers.push('Control')
  }
  if (event.altKey) {
    modifiers.push('Alt')
  }
  const hasShortcutModifier = event.metaKey || event.ctrlKey || event.altKey
  // Why: Ctrl+Shift+R is a browser shortcut, but plain Shift+R should still
  // flow through as printable text for the remote page.
  if (event.shiftKey && (event.key.length !== 1 || hasShortcutModifier)) {
    modifiers.push('Shift')
  }
  if (modifiers.length === 0 || ['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) {
    return null
  }
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  return `${modifiers.join('+')}+${key}`
}

/** A key whose text comes from the input method or the layout, so it reaches the page as text. */
export function isRemoteBrowserProxyTextKey(event: KeyboardEvent): boolean {
  const platform = getShortcutPlatform()
  return (
    isImeOwnedKeyboardEvent(event) ||
    textInputOwnsComposition(event) ||
    // Off macOS a plain Alt chord types nothing, so only AltGr (Ctrl+Alt on Windows) is text.
    (shortcutProducesText(event, platform) && (platform === 'darwin' || event.ctrlKey))
  )
}

/** Takes a commit, or text inserted without composing (Option characters, punctuation, the emoji picker). */
export function takeRemoteBrowserProxyText(event: {
  nativeEvent: Event
  currentTarget: HTMLTextAreaElement
}): string | null {
  // Mobile browsers can leave InputEvent.isComposing false mid-composition; the proxy tracks dataset.composing.
  if (
    'composing' in event.currentTarget.dataset ||
    (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing)
  ) {
    return null
  }
  const text = event.currentTarget.value
  event.currentTarget.value = ''
  return text || null
}

const PROXY_BEFORE_INPUT_KEYS: Record<string, string> = {
  deleteContentBackward: 'Backspace',
  deleteContentForward: 'Delete',
  insertLineBreak: 'Enter',
  insertParagraph: 'Enter'
}

/**
 * Maps an Android/mobile soft-keyboard `beforeinput` edit on an empty, non-composing proxy
 * to its remote keypress key. Non-empty or composing proxies own the edit locally.
 */
export function getRemoteBrowserProxyBeforeInputKey(event: {
  inputType: string
  isComposing?: boolean
  currentTarget: HTMLTextAreaElement
}): string | null {
  const key = PROXY_BEFORE_INPUT_KEYS[event.inputType]
  if (
    !key ||
    event.isComposing === true ||
    'composing' in event.currentTarget.dataset ||
    event.currentTarget.value !== ''
  ) {
    return null
  }
  return key
}

/** True when a preceding non-IME keydown already forwarded this key (plain or modified chord). */
export function didKeyDownAlreadySendBeforeInputKey(
  lastKeyDownSent: string | null,
  beforeInputKey: string
): boolean {
  return (
    lastKeyDownSent !== null &&
    (lastKeyDownSent === beforeInputKey || lastKeyDownSent.endsWith(`+${beforeInputKey}`))
  )
}

/** True when an input event only inserted a newline after beforeinput already sent Enter. */
export function isRemoteBrowserLineBreakInput(event: {
  nativeEvent: Event
  currentTarget: HTMLTextAreaElement
}): boolean {
  if (!(event.nativeEvent instanceof InputEvent)) {
    return false
  }
  const { inputType } = event.nativeEvent
  if (inputType !== 'insertLineBreak' && inputType !== 'insertParagraph') {
    return false
  }
  return event.currentTarget.value === '\n' || event.currentTarget.value === '\r\n'
}

const REMOTE_TAB_REFRESH_KEYS = new Set([
  'Enter',
  'Meta+r',
  'Meta+Shift+r',
  'Control+r',
  'Control+Shift+r'
])

/** True when a forwarded key can navigate or reload the remote page. */
export function shouldRefreshRemoteTabInfoAfterKey(key: string): boolean {
  return REMOTE_TAB_REFRESH_KEYS.has(key)
}
