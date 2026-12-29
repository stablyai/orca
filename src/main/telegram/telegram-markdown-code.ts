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

// Bots often indent a real fence under a list item or a step title, even across blank lines.
// Only a leading example has no such context. Stop at the first preceding nonblank line.
function startsReply(lines: readonly string[], start: number): boolean {
  for (let i = start - 1; i >= 0; i--) {
    if (lines[i]?.trim()) {
      return false
    }
  }
  return true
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
  const fenceIndent = new RegExp(`^ {0,${fence.indent}}`)
  const codeLines: string[] = []
  let i = start + 1
  while (i < lines.length && !isClosingFence(lines[i] ?? '', fence)) {
    codeLines.push((lines[i] ?? '').replace(fenceIndent, ''))
    i += 1
  }
  // An indented example includes both fence lines. An outdented body is a real code block.
  if (fence.indent >= 4 && lines[i]?.startsWith('    ') && startsReply(lines, start)) {
    const example = lines.slice(start, i + 1)
    if (example.every((line) => line.startsWith('    ') || !line.trim())) {
      return { lang: '', codeLines: example.map((line) => line.slice(4)), nextLine: i + 1 }
    }
  }
  return {
    lang: fence.lang,
    codeLines,
    nextLine: i + 1
  }
}
