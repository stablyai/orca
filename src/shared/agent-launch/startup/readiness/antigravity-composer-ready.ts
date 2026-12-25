export const ANTIGRAVITY_SHORTCUTS_HINT = '? for shortcuts'

export const SGR_RUN = '(?:\\x1b\\[[0-9;:]*m)*'
// The rule / `>` / rule composer rows, which a custom statusLine keeps after replacing the hint (#38930).
const ANTIGRAVITY_COMPOSER_ROWS = new RegExp(
  `\\u2500{8}${SGR_RUN}\\r?\\n${SGR_RUN}>(?:\\s+[A-Za-z][A-Za-z-]*\\s+mode:[^\\n]*)?${SGR_RUN}\\r?\\n${SGR_RUN}\\u2500{8}`
)
const LIST_FOOTER_MAX_GAP = 160
const LIST_FOOTER_WORD = 'chat'
const ESC = 0x1b
const LEFT_BRACKET = 0x5b
const DIVIDER = 0x2502

/** agy's hint row or composer rows, except a hint that ends Agent View's list-focused footer (`... alt+] chat │ ? for shortcuts`). */
export function antigravityComposerReady(text: string): boolean {
  const hint = ANTIGRAVITY_SHORTCUTS_HINT
  for (let at = text.indexOf(hint); at !== -1; at = text.indexOf(hint, at + hint.length)) {
    if (!endsListFocusedFooter(text, at)) {
      return true
    }
  }
  return ANTIGRAVITY_COMPOSER_ROWS.test(text)
}

// agy 1.6.1 fills the gap after `chat` with SGR, ECH and CUP sequences, so skip whitespace, the divider and complete CSIs (bounded, linear).
function endsListFocusedFooter(text: string, hintAt: number): boolean {
  const floor = Math.max(0, hintAt - LIST_FOOTER_MAX_GAP)
  let cursor = hintAt
  while (cursor > floor) {
    const code = text.charCodeAt(cursor - 1)
    if (code === DIVIDER || code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      cursor -= 1
      continue
    }
    const csiStart = completeCsiStartBefore(text, cursor, floor)
    if (csiStart === -1) {
      break
    }
    cursor = csiStart
  }
  const wordAt = cursor - LIST_FOOTER_WORD.length
  return (
    wordAt >= 0 &&
    text.startsWith(LIST_FOOTER_WORD, wordAt) &&
    (wordAt === 0 || !/\w/.test(text[wordAt - 1]) || completeCsiStartBefore(text, wordAt, 0) !== -1)
  )
}

/** Start of the complete `ESC [ params final` sequence ending at `end`, or -1. */
function completeCsiStartBefore(text: string, end: number, floor: number): number {
  const final = text.charCodeAt(end - 1)
  if (!(final >= 0x40 && final <= 0x7e)) {
    return -1
  }
  let cursor = end - 1
  while (cursor > floor) {
    const code = text.charCodeAt(cursor - 1)
    if (code < 0x20 || code > 0x3f) {
      break
    }
    cursor -= 1
  }
  return cursor - 2 >= floor &&
    text.charCodeAt(cursor - 1) === LEFT_BRACKET &&
    text.charCodeAt(cursor - 2) === ESC
    ? cursor - 2
    : -1
}
