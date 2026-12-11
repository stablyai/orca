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

/** Replaces fenced code blocks (backtick or tilde, 3+ chars) with a placeholder string. */
export function replaceFencedCodeBlocks(markdown: string, replacement: string): string {
  if (!markdown.includes('```') && !markdown.includes('~~~')) {
    return markdown
  }
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length;) {
    const fenced = readFencedCodeBlock(lines, i)
    if (fenced) {
      out.push(replacement)
      i = fenced.nextLine
    } else {
      out.push(lines[i] ?? '')
      i += 1
    }
  }
  return out.join('\n')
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
