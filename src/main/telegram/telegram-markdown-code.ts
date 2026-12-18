// Fenced code block parsing for Telegram formatting; fence lines keep any indentation.

type FencedCodeBlock = {
  lang: string
  codeLines: string[]
  nextLine: number
}

type CodeFence = { char: string; length: number; lang: string; indent: number }

const OPENING_FENCE_RE = /^(`{3,}|~{3,})(.*)$/s
const CLOSING_FENCE_RE = /^(`{3,}|~{3,})$/
const FENCE_LANG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_+#.-]*/

function indentationAt(line: string): number {
  let col = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch !== ' ' && ch !== '\t') {
      break
    }
    col += ch === ' ' ? 1 : 4 - (col % 4)
  }
  return col
}

function stripIndentColumns(line: string, columns: number): string {
  if (columns <= 0) {
    return line
  }
  let col = 0
  let i = 0
  while (i < line.length && col < columns) {
    const ch = line[i]
    if (ch === ' ') {
      col += 1
      i += 1
      continue
    }
    if (ch !== '\t') {
      break
    }
    const width = 4 - (col % 4)
    if (col + width <= columns) {
      col += width
      i += 1
      continue
    }
    return `${' '.repeat(col + width - columns)}${line.slice(i + 1)}`
  }
  return line.slice(i)
}

function parseOpeningFence(line: string): CodeFence | null {
  const trimmed = line.trimStart()
  const [, run = '', info = ''] = OPENING_FENCE_RE.exec(trimmed) ?? []
  const char = run.charAt(0)
  // A same-length run later on the line closes an inline span (`` ```foo``` ``); other backticks are fence meta.
  if (!run || (char === '`' && (info.match(/`+/g)?.includes(run) ?? false))) {
    return null
  }
  return {
    char,
    length: run.length,
    lang: FENCE_LANG_RE.exec(info.trim())?.[0] ?? '',
    indent: indentationAt(line)
  }
}

function isClosingFence(line: string, fence: CodeFence): boolean {
  const run = CLOSING_FENCE_RE.exec(line.trim())?.[1]
  return run !== undefined && run.startsWith(fence.char) && run.length >= fence.length
}

function readFenceBody(
  fence: CodeFence,
  lines: readonly string[],
  bodyStart: number,
  minIndent: number
): FencedCodeBlock {
  const codeLines: string[] = []
  let i = bodyStart
  let closed = false
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (minIndent > 0 && line.trim() !== '' && indentationAt(line) < minIndent) {
      break
    }
    if (isClosingFence(line, fence)) {
      closed = true
      break
    }
    codeLines.push(stripIndentColumns(line, fence.indent))
    i += 1
  }
  return {
    lang: fence.lang,
    codeLines,
    nextLine: closed ? i + 1 : i
  }
}

/** True when line opens a fence at or beyond minIndent; never scans the fence body. */
export function isFenceOpener(line: string, options?: { minIndent?: number }): boolean {
  const fence = parseOpeningFence(line)
  if (!fence) {
    return false
  }
  const minIndent = options?.minIndent ?? 0
  return minIndent <= 0 || fence.indent >= minIndent
}

/** Reads the fenced code block opening at lines[start]; an unclosed fence runs to the end. */
export function readFencedCodeBlock(
  lines: readonly string[],
  start: number,
  options?: { minIndent?: number }
): FencedCodeBlock | null {
  const fence = parseOpeningFence(lines[start] ?? '')
  if (!fence) {
    return null
  }
  const minIndent = options?.minIndent ?? 0
  if (minIndent > 0 && fence.indent < minIndent) {
    return null
  }
  return readFenceBody(fence, lines, start + 1, minIndent)
}

/** Reads a fence whose opener is list item content (e.g. `- ```ts`); body starts at lines[start]. */
export function readFencedCodeBlockFromContent(
  content: string,
  lines: readonly string[],
  start: number,
  options?: { minIndent?: number; indent?: number }
): FencedCodeBlock | null {
  const parsed = parseOpeningFence(content)
  if (!parsed) {
    return null
  }
  const minIndent = options?.minIndent ?? 0
  const fence = { ...parsed, indent: options?.indent ?? parsed.indent }
  if (minIndent > 0 && fence.indent < minIndent) {
    return null
  }
  return readFenceBody(fence, lines, start, minIndent)
}
