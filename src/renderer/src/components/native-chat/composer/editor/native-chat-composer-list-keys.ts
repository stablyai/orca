import { isLatinShortcutKey } from '../../../../../../shared/keybindings/input-key-identities'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import {
  continueListAtEnter,
  shiftListIndent,
  toggleInlineMark,
  type NativeChatTextChange
} from './native-chat-markdown-list-lines'
import type { NativeChatComposerInput } from './native-chat-composer-input'

/** Fields the list handler reads. A React keyboard event has them. */
type ComposerListKeyEvent = {
  key: string
  code?: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  preventDefault(): void
}

function changeFor(
  event: ComposerListKeyEvent,
  text: string,
  from: number,
  to: number
): NativeChatTextChange | null {
  const mod = isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  const key = event.key.toLowerCase()
  // Non-Latin layouts report the typed character in key (и) and the physical key in code (KeyB).
  const letter = isLatinShortcutKey(key)
    ? key
    : (event.code?.match(/^Key([A-Z])$/)?.[1]?.toLowerCase() ?? key)
  if (
    mod &&
    !event.altKey &&
    !event.shiftKey &&
    (letter === 'i' || (letter === 'b' && from !== to))
  ) {
    return toggleInlineMark(text, from, to, letter === 'b' ? '**' : '*')
  }
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return null
  }
  if (event.key === 'Tab') {
    return shiftListIndent(text, from, to, event.shiftKey)
  }
  return event.key === 'Enter' && !event.shiftKey && from === to
    ? continueListAtEnter(text, from)
    : null
}

/** List Enter/Tab and bold/italic chords as plain-text edits; false leaves the key to send or default. */
export function handleNativeChatListKey(
  event: ComposerListKeyEvent,
  input: NativeChatComposerInput | null
): boolean {
  const { selectionStart: from, selectionEnd: to } = input ?? {}
  if (!input?.applyTextChange || from == null || to == null) {
    return false
  }
  const change = changeFor(event, input.value, from, to)
  if (!change) {
    return false
  }
  // A rejected edit still owns the key. Falling through would send the draft.
  input.applyTextChange(change)
  event.preventDefault()
  return true
}
