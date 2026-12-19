// Prefer precise chat file paths over recall: missed link is tolerable, false prose/version tap is broken navigation.

import { parseFileLinkLocation } from '../../../../../src/shared/file-links/file-link-location'

export type FilePathSegment =
  | { type: 'text'; value: string }
  | { type: 'file'; value: string; path: string }

// Allow explicit source/config extensions, not arbitrary suffixes that match prose abbreviations or domains.
const FILE_EXTENSIONS = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'md',
  'mdx',
  'markdown',
  'txt',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'fish',
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'lock',
  'sql',
  'graphql',
  'gql',
  'proto',
  'xml',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'avif',
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'oga',
  'flac',
  'opus',
  'pdf',
  'vue',
  'svelte',
  'astro',
  'dart',
  'ex',
  'exs',
  'erl',
  'lua',
  'pl',
  'r',
  'scala',
  'clj',
  'gradle',
  'dockerfile',
  'gitignore',
  'npmrc'
] as const

const EXTENSION_SET = new Set<string>(FILE_EXTENSIONS)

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

// Accept host-native Windows drives/UNC/POSIX paths regardless of phone OS, plus bounded trailing :line(:col).
const CANDIDATE_PATTERN = new RegExp(
  `(?:(?<![:/\\\\@.]|${SPACED_WORD_SOURCE})(?:[A-Za-z]:[\\\\/]|\\\\\\\\|[\\\\/])(?:${SPACED_SEG_CHAR}+[\\\\/])*` +
    `|(?<![:/\\\\@.~+-]|${SPACED_WORD_SOURCE})(?:${SPACED_SEG_CHAR}+[\\\\/])+)` +
    `${SPACED_STEM_CHAR}+\\.[A-Za-z0-9]+(?::[1-9]\\d*(?::[1-9]\\d*)?(?![\\w@%]))?`,
  'gu'
)

// Skip overlong inline runs to bound candidate regex’s super-linear backtracking.
const MAX_DETECTION_LENGTH = 2000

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

function nextCodePoint(text: string, index: number): string {
  if (index >= text.length) {
    return ''
  }
  const high = text.charCodeAt(index)
  if (high >= 0xd800 && high <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1)
    if (low >= 0xdc00 && low <= 0xdfff) {
      return text.slice(index, index + 2)
    }
  }
  return text[index]!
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

function isValidLeadingBoundary(
  text: string,
  matchIndex: number,
  prev: string,
  candidate: string
): boolean {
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

function isValidTrailingBoundary(next: string): boolean {
  if (next === '') {
    return true
  }
  if (next === '/' || next === '\\' || next === '_' || next === '~') {
    return false
  }
  return !(WORD_CHAR.test(next) && !UNSPACED_WORD_CHAR.test(next))
}

// Mid-token @ marks email/git URL; segment-leading @scope remains eligible package path.
function hasMidTokenAt(candidate: string): boolean {
  return /[^\\/]@/.test(candidate)
}

// Split trailing numeric :line(:col); preserve Windows drive colon.
export function splitFilePathLineSuffix(pathText: string): {
  path: string
  line: number | null
  column: number | null
} {
  const parsed = parseFileLinkLocation(pathText)
  if (!parsed || (parsed.line === null && parsed.column === null)) {
    return { path: pathText, line: null, column: null }
  }
  return {
    path: parsed.pathText,
    line: parsed.line,
    column: parsed.column
  }
}

function isOpenablePath(pathText: string): boolean {
  const { path: candidate } = splitFilePathLineSuffix(pathText)
  if (candidate.includes('://') || hasMidTokenAt(candidate)) {
    return false
  }
  if (!/[\\/]/.test(candidate)) {
    return false
  }
  const lastSeparator = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\'))
  const lastSegment = candidate.slice(lastSeparator + 1)
  const dot = lastSegment.lastIndexOf('.')
  // Require real name.ext in final segment; bare dotfiles lack reliable extension signal.
  if (dot <= 0) {
    return false
  }
  const ext = lastSegment.slice(dot + 1).toLowerCase()
  if (!EXTENSION_SET.has(ext)) {
    return false
  }
  // Reject purely numeric extension so version tails do not become file links.
  if (/^\d+$/.test(ext)) {
    return false
  }
  return true
}

// Remove ./ for clean worktree-relative path; preserve meaningful ../.
export function normalizeFilePath(path: string): string {
  return path.replace(/^\.[\\/]/, '')
}

// Return ordered path/plain-text segments preserving every input character, or one plain segment on no match.
export function detectFilePathSegments(text: string): FilePathSegment[] {
  // Skip regex without dot, separator, or above length cap; all valid paths need both and long runs risk backtracking.
  if (
    text.length > MAX_DETECTION_LENGTH ||
    !text.includes('.') ||
    (!text.includes('/') && !text.includes('\\'))
  ) {
    return [{ type: 'text', value: text }]
  }
  const segments: FilePathSegment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  CANDIDATE_PATTERN.lastIndex = 0

  while ((match = CANDIDATE_PATTERN.exec(text))) {
    const candidate = match[0]
    // Exclude URL remnants, mid-word tails, and partial suffixes after non-ASCII/unspaced folders.
    const { char: prev } = previousCodePointInfo(text, match.index)
    if (!isValidLeadingBoundary(text, match.index, prev, candidate)) {
      continue
    }
    const next = nextCodePoint(text, match.index + candidate.length)
    if (!isValidTrailingBoundary(next)) {
      continue
    }
    if (!isOpenablePath(candidate)) {
      continue
    }
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, match.index) })
    }
    segments.push({ type: 'file', value: candidate, path: normalizeFilePath(candidate) })
    lastIndex = match.index + candidate.length
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) })
  }
  if (segments.length === 0) {
    return [{ type: 'text', value: text }]
  }
  return segments
}

// Inline-code context permits bare known-extension file.ts (with optional line/column), unlike ambiguous prose.
export function isFilePathCodeSpan(code: string): boolean {
  const trimmed = code.trim()
  if (!trimmed || /\s/.test(trimmed)) {
    return false
  }
  if (trimmed.includes('://') || hasMidTokenAt(trimmed)) {
    return false
  }
  if (isOpenablePath(trimmed)) {
    return true
  }
  // Accept clean name.ext with known extension and optional citation tail in separator-less code spans.
  const { path } = splitFilePathLineSuffix(trimmed)
  if (/[\\/]/.test(path)) {
    return false
  }
  const dot = path.lastIndexOf('.')
  if (dot <= 0) {
    return false
  }
  const name = path.slice(0, dot)
  const ext = path.slice(dot + 1).toLowerCase()
  if (/[^\p{L}\p{Mn}\p{Mc}\p{Nd}_.@+-]|[\p{Variation_Selector}\u2139]/u.test(name)) {
    return false
  }
  return EXTENSION_SET.has(ext)
}
