import { PROSE_LINE_RANGE_END } from '../../../../../src/shared/file-links/file-link-location'

// Scripts written without word spaces (plus shared kana marks ー, ゙, ゚) where prose glues directly to paths.
const UNSPACED_SCRIPT_SOURCE =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}\\p{Script=Yi}\\p{Script=Bopomofo}\\u3031-\\u3035\\u303C\\u3099\\u309A\\u30FC\\uFF70\\uFF9E\\uFF9F'

// Word chars: letters, decimal digits (excluding ①/¹), and combining marks, minus emoji U+2139 (ℹ) and variation selectors (U+FE0F).
const EXCLUDED_EMOJI_OR_VS = '\\p{Variation_Selector}\\u2139'
const WORD_CHAR_SOURCE = `(?:(?![${EXCLUDED_EMOJI_OR_VS}])[\\p{L}\\p{Mn}\\p{Mc}\\p{Nd}])`
const WORD_CHAR = new RegExp(`^${WORD_CHAR_SOURCE}$`, 'u')
const UNSPACED_WORD_CHAR = new RegExp(`(?=${WORD_CHAR_SOURCE})[${UNSPACED_SCRIPT_SOURCE}]`, 'u')

// Safe leading boundary before a single leading slash (/abs/path); excludes closers, symbols, and word chars.
const SAFE_PREFIX_BEFORE_SLASH = /^[\s\p{Ps}\p{Pi}"'`,;=<>|、，。：；！？—–…]$/u

// Explicit roots that cannot be the tail of an unspaced folder name (unlike bare A/src/main.ts or /Button.tsx).
const EXPLICIT_ROOT_AFTER_UNSPACED = /^(?:\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|\\\\)/

// Exclude unspaced scripts and emoji variation/enclosing marks so glued prose/emoji never corrupt paths.
const SPACED_WORD_SOURCE = `(?:(?![${UNSPACED_SCRIPT_SOURCE}${EXCLUDED_EMOJI_OR_VS}])[\\p{L}\\p{Mn}\\p{Mc}\\p{Nd}_])`
const SPACED_SEG_CHAR = `(?:(?![${UNSPACED_SCRIPT_SOURCE}${EXCLUDED_EMOJI_OR_VS}])[\\p{L}\\p{Mn}\\p{Mc}\\p{Nd}_.@~+-])`
const SPACED_STEM_CHAR = `(?:(?![${UNSPACED_SCRIPT_SOURCE}${EXCLUDED_EMOJI_OR_VS}])[\\p{L}\\p{Mn}\\p{Mc}\\p{Nd}_.@+-])`

// Accept host-native Windows drives/UNC/POSIX paths regardless of phone OS, plus a trailing location or line range.
// Single leading / or \ shares the ~+- lookbehind so repeated -/ runs never backtrack quadratically.
export const FILE_PATH_CANDIDATE_PATTERN = new RegExp(
  `(?:(?<![:/\\\\@.]|${SPACED_WORD_SOURCE})(?:[A-Za-z]:[\\\\/]|\\\\\\\\)` +
    `|(?<![:/\\\\@.~+-]|${SPACED_WORD_SOURCE})(?:[\\\\/]|${SPACED_SEG_CHAR}+[\\\\/]))` +
    `(?:${SPACED_SEG_CHAR}+[\\\\/])*` +
    `${SPACED_STEM_CHAR}+\\.[A-Za-z0-9]+(?::[1-9]\\d*(?::[1-9]\\d*)?(?:${PROSE_LINE_RANGE_END}(?!~))?(?![\\w@%]))?`,
  'gu'
)

export const INVALID_CODE_SPAN_NAME_CHAR =
  /[^\p{L}\p{Mn}\p{Mc}\p{Nd}_.@+-]|[\p{Variation_Selector}\u2139]/u

function previousCodePointInfo(text: string, index: number): { char: string; start: number } {
  if (index <= 0) {
    return { char: '', start: 0 }
  }
  const low = text.charCodeAt(index - 1)
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2)
    if (high >= 0xd800 && high <= 0xdbff) {
      return { char: text.slice(index - 2, index), start: index - 2 }
    }
  }
  return { char: text[index - 1]!, start: index - 1 }
}

function nextCodePointInfo(text: string, index: number): { char: string; end: number } {
  if (index >= text.length) {
    return { char: '', end: index }
  }
  const high = text.charCodeAt(index)
  if (high >= 0xd800 && high <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1)
    if (low >= 0xdc00 && low <= 0xdfff) {
      return { char: text.slice(index, index + 2), end: index + 2 }
    }
  }
  return { char: text[index]!, end: index + 1 }
}

// Reject matches after an unspaced folder segment (src/组件./Button.tsx) while allowing prose before an explicit root (见./src/a.ts).
function isContinuationAfterUnspacedSegment(text: string, matchIndex: number): boolean {
  let cursor = matchIndex
  while (cursor > 0) {
    const prev = previousCodePointInfo(text, cursor)
    if (UNSPACED_WORD_CHAR.test(prev.char)) {
      cursor = prev.start
      continue
    }
    return prev.char === '/' || prev.char === '\\'
  }
  return false
}

// Reject partial filenames when an unspaced run immediately resumes a known extension (docs/über.ts说明.md).
function hasUnspacedExtensionContinuation(
  text: string,
  endIndex: number,
  knownExtensions: ReadonlySet<string>
): boolean {
  let cursor = endIndex
  while (cursor < text.length) {
    const next = nextCodePointInfo(text, cursor)
    if (UNSPACED_WORD_CHAR.test(next.char)) {
      cursor = next.end
      continue
    }
    break
  }
  if (cursor === endIndex || text[cursor] !== '.') {
    return false
  }
  const extMatch = /^\.([A-Za-z0-9]+)/.exec(text.slice(cursor))
  return extMatch !== null && knownExtensions.has(extMatch[1]!.toLowerCase())
}

export function isValidFileUriLeadingBoundary(text: string, matchIndex: number): boolean {
  const { char: prev } = previousCodePointInfo(text, matchIndex)
  if (prev === '') {
    return true
  }
  // Reject RFC 3986 scheme continuation chars ([A-Za-z0-9+.-]) and path/identifier prefixes before file://.
  if (
    prev === ':' ||
    prev === '/' ||
    prev === '\\' ||
    prev === '.' ||
    prev === '+' ||
    prev === '-' ||
    prev === '@' ||
    prev === '_'
  ) {
    return false
  }
  return !WORD_CHAR.test(prev) || UNSPACED_WORD_CHAR.test(prev)
}

export function isValidFilePathLeadingBoundary(
  text: string,
  matchIndex: number,
  candidate: string
): boolean {
  const { char: prev } = previousCodePointInfo(text, matchIndex)
  if (prev === '') {
    return true
  }
  if (
    prev === ':' ||
    prev === '/' ||
    prev === '\\' ||
    prev === '.' ||
    prev === '@' ||
    prev === '_'
  ) {
    return false
  }
  // A single leading slash (/Button.tsx) needs whitespace or opening punctuation, never a closer, emoji, or word.
  if (/^(?:\/|\\(?!\\))/.test(candidate)) {
    return SAFE_PREFIX_BEFORE_SLASH.test(prev)
  }
  if (!WORD_CHAR.test(prev)) {
    return true
  }
  // Glued to an unspaced-script word, only explicit roots (./, ../, ~/, C:\, \\) avoid partial-tail false links.
  return (
    UNSPACED_WORD_CHAR.test(prev) &&
    EXPLICIT_ROOT_AFTER_UNSPACED.test(candidate) &&
    !isContinuationAfterUnspacedSegment(text, matchIndex)
  )
}

export function isValidFilePathTrailingBoundary(
  text: string,
  endIndex: number,
  knownExtensions: ReadonlySet<string>
): boolean {
  const { char: next } = nextCodePointInfo(text, endIndex)
  if (next === '') {
    return true
  }
  if (next === '/' || next === '\\' || next === '_' || next === '~') {
    return false
  }
  if (!WORD_CHAR.test(next)) {
    return true
  }
  return (
    UNSPACED_WORD_CHAR.test(next) &&
    !hasUnspacedExtensionContinuation(text, endIndex, knownExtensions)
  )
}
