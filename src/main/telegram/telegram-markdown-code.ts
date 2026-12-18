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
    indent: line.search(/[^ ]/)
  }
}

function isClosingFence(line: string, fence: CodeFence): boolean {
  const run = CLOSING_FENCE_RE.exec(line.trim())?.[1]
  return run !== undefined && run.startsWith(fence.char) && run.length >= fence.length
}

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
  const fenceIndent = new RegExp(`^ {0,${fence.indent}}`)
  const minIndent = options?.minIndent ?? 0
  const codeLines: string[] = []
  let i = start + 1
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
    codeLines.push(line.replace(fenceIndent, ''))
    i += 1
  }
  return {
    lang: fence.lang,
    codeLines,
    nextLine: closed ? i + 1 : i
  }
}
