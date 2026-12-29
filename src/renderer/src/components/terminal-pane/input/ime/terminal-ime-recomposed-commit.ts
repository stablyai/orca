import type { Terminal } from '@xterm/xterm'

// Samsung Keyboard applies a suggestion by recomposing the word already sent to the PTY (#50509).
export type TerminalImeCompositionOrigin = {
  value: string
  caret: number
}

const DEL = '\x7f'
let graphemes: Intl.Segmenter | null | undefined
const SOFT_KEYBOARD_KEYS = new Set(['Unidentified', 'Process', 'Shift', 'CapsLock'])

/** Null unless the caret is collapsed: a selection (xterm's context-menu copy) was never typed. */
export function captureTerminalImeCompositionOrigin(
  target: EventTarget | null
): TerminalImeCompositionOrigin | null {
  if (!(target instanceof HTMLTextAreaElement) || target.selectionStart !== target.selectionEnd) {
    return null
  }
  return { value: target.value, caret: target.selectionEnd }
}

/** The cursor row up to the cursor, where the shell echoed what was typed. */
export function readTerminalTextBeforeCursor(terminal: Pick<Terminal, 'buffer'>): string {
  const buffer = terminal.buffer.active
  return (
    buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true, 0, buffer.cursorX) ?? ''
  )
}

/**
 * PTY input for a commit that rewrote the word before the caret it started at: one DEL per
 * replaced character, then the new text. Null when the commit only inserted at the caret (xterm's
 * own commit covers that), when it spans more than one word, when a replaced character is a
 * multi-code-point cluster (shells and TUIs disagree on how many DELs erase one), or when the
 * screen doesn't show the replaced text right before the cursor: history recall, Tab, arrows or
 * paste leave the textarea out of step with the shell line, and DELs would hit other text.
 */
export function resolveRecomposedCommitInput(
  origin: TerminalImeCompositionOrigin,
  committedValue: string,
  textBeforeCursor: string,
  commitData: string
): string | null {
  const sent = origin.value.slice(0, origin.caret)
  const unsent = origin.value.slice(origin.caret)
  if (!committedValue.endsWith(unsent)) {
    return null
  }
  const target = committedValue.slice(0, committedValue.length - unsent.length)
  let diverge = 0
  while (diverge < sent.length && sent[diverge] === target[diverge]) {
    diverge++
  }
  if (diverge === sent.length) {
    return null
  }
  const replaced = graphemesFrom(sent, diverge)
  if (!replaced) {
    return null
  }
  const removed = replaced.text
  const inserted = target.slice(replaced.start)
  const word = inserted.trimEnd()
  const following = inserted.slice(word.length)
  // A cancelled or cleared composition only removes text; the PTY keeps what it was sent.
  // Samsung's auto-space can land before xterm's finalizer, so a trailing space may follow the word.
  if (
    removed === '' ||
    word === '' ||
    /\s/.test(removed) ||
    /\s/.test(word) ||
    !textBeforeCursor.endsWith(sent.slice(sent.search(/\S+$/)))
  ) {
    return null
  }
  // xterm sends input that followed the commit either in its commit data or on its own; keep its choice.
  return DEL.repeat(replaced.count) + word + (commitData.endsWith(following) ? following : '')
}

/** The clusters from the one containing `index` to the end, or null if any spans several code points. */
function graphemesFrom(
  text: string,
  index: number
): { start: number; text: string; count: number } | null {
  // Older Firefox has no Segmenter; without cluster bounds the DEL count can't be trusted.
  // Fixed locale: these bounds count DELs, they aren't shown to the user.
  graphemes ??=
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('en', { granularity: 'grapheme' })
      : null
  if (!graphemes) {
    return null
  }
  const segments = [...graphemes.segment(text)].filter(
    (segment) => segment.index + segment.segment.length > index
  )
  if (segments.some((segment) => [...segment.segment].length > 1)) {
    return null
  }
  const start = segments[0]?.index ?? text.length
  return { start, text: text.slice(start), count: segments.length }
}

/**
 * Tab, arrows, history and control chords move or edit the shell line without touching xterm's
 * textarea, so its text stops matching the line until Enter clears it. Null leaves it as it was.
 */
export function textareaStalenessAfterKey(event: KeyboardEvent): boolean | null {
  if (event.key === 'Enter') {
    return false
  }
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return true
  }
  return event.key.length > 1 && !SOFT_KEYBOARD_KEYS.has(event.key) ? true : null
}
