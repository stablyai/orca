// Fenced code block and inline code span parsing for Telegram formatting; fence lines keep any indentation.
import { createRawMarkdownCodeSpanScanner } from '../../shared/markdown/markdown-code-span-runs'
import { skipMarkdownBacktickRun } from '../../shared/markdown/markdown-code-span-scanner'

type FencedCodeBlock = {
  lang: string
  codeLines: string[]
  nextLine: number
}

type CodeFence = { char: string; length: number; lang: string }

const OPENING_FENCE_RE = /^(`{3,}|~{3,})(.*)$/s
const CLOSING_FENCE_RE = /^(`{3,}|~{3,})$/
const FENCE_LANG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_+#.-]*/

function parseOpeningFence(line: string): CodeFence | null {
  const trimmed = line.trimStart()
  const [, run = '', info = ''] = OPENING_FENCE_RE.exec(trimmed) ?? []
  const char = run.charAt(0)
  // A same-length run later on the line closes an inline span (`` ```foo``` ``); other backticks are fence meta.
  if (!run || (char === '`' && (info.match(/`+/g)?.includes(run) ?? false))) {
    return null
  }
  return { char, length: run.length, lang: FENCE_LANG_RE.exec(info.trim())?.[0] ?? '' }
}

function isClosingFence(line: string, fence: CodeFence): boolean {
  const run = CLOSING_FENCE_RE.exec(line.trim())?.[1]
  return run !== undefined && run.startsWith(fence.char) && run.length >= fence.length
}

/** Reads the fenced code block opening at lines[start]; an unclosed fence runs to the end. */
export function readFencedCodeBlock(
  lines: readonly string[],
  start: number
): FencedCodeBlock | null {
  const fence = parseOpeningFence(lines[start] ?? '')
  if (!fence) {
    return null
  }
  const codeLines: string[] = []
  let i = start + 1
  while (i < lines.length && !isClosingFence(lines[i] ?? '', fence)) {
    codeLines.push(lines[i] ?? '')
    i += 1
  }
  return {
    lang: fence.lang,
    codeLines,
    nextLine: i + 1
  }
}

/** Replaces code spans delimited by equal-length backtick runs; unmatched runs stay literal. */
export function replaceInlineCodeSpans(raw: string, onCodeSpan: (code: string) => string): string {
  if (!raw.includes('`')) {
    return raw
  }
  const codeSpans = createRawMarkdownCodeSpanScanner(raw)
  const parts: string[] = []
  let textPos = 0
  for (let i = raw.indexOf('`'); i !== -1; i = raw.indexOf('`', i)) {
    const openEnd = skipMarkdownBacktickRun(raw, i)
    const spanEnd = codeSpans.findSpanEnd(i)
    if (spanEnd === null) {
      i = openEnd
      continue
    }
    let code = raw.slice(openEnd, spanEnd - (openEnd - i))
    // §6.1: one space of padding on both sides is stripped unless the span is only spaces.
    if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
      code = code.slice(1, -1)
    }
    parts.push(raw.slice(textPos, i), onCodeSpan(code))
    textPos = spanEnd
    i = spanEnd
  }
  parts.push(raw.slice(textPos))
  return parts.join('')
}

/** Reads a link destination, keeping balanced and escaped parentheses; null leaves it as text. */
export function readLinkDestination(
  text: string,
  start: number
): { url: string; end: number } | null {
  let url = ''
  let depth = 0
  for (let index = start; index < text.length; index += 1) {
    const char = text[index] ?? ''
    if (char === '\\' && index + 1 < text.length) {
      const escaped = text[index + 1] ?? ''
      url += escaped === '(' || escaped === ')' || escaped === '\\' ? escaped : char + escaped
      index += 1
      continue
    }
    // A code-span placeholder starts with U+E000, which cannot be part of a destination.
    if (/\s/.test(char) || char.charCodeAt(0) === 0xe000) {
      return null
    }
    if (char === '(') {
      depth += 1
      url += char
      continue
    }
    if (char === ')') {
      if (depth === 0) {
        return url ? { url, end: index + 1 } : null
      }
      depth -= 1
    }
    url += char
  }
  return null
}
