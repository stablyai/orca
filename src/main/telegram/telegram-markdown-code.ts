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
const LIST_MARKER_RE = /^(\s*)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/
const DIVIDER_RE = /^ {0,3}([-_*])(?:[ \t]*\1){2,}[ \t]*$/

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

function enclosingListContentIndents(lines: readonly string[], end: number): number[] {
  const stack: { markerIndent: number; contentIndent: number }[] = []
  let prevBlank = true
  for (let k = 0; k < end; k += 1) {
    const line = lines[k] ?? ''
    if (line.trim() === '') {
      prevBlank = true
      continue
    }
    const marker = LIST_MARKER_RE.exec(line)
    if (marker && !DIVIDER_RE.test(line)) {
      const markerIndent = (marker[1] ?? '').length
      const afterSpaces = marker[3]?.length ?? 1
      while (stack.at(-1) && stack.at(-1)!.markerIndent >= markerIndent) {
        stack.pop()
      }
      stack.push({
        markerIndent,
        contentIndent:
          markerIndent + (marker[2] ?? '').length + (afterSpaces <= 4 ? afterSpaces : 1)
      })
      prevBlank = false
      continue
    }
    if (prevBlank) {
      const lineIndent = line.length - line.trimStart().length
      while (stack.at(-1) && lineIndent < stack.at(-1)!.contentIndent) {
        stack.pop()
      }
    }
    prevBlank = false
  }
  return stack.map((entry) => entry.contentIndent)
}

function readIndentedFenceBlock(lines: readonly string[], start: number): FencedCodeBlock {
  const codeLines: string[] = []
  let nextLine = start
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (line.trim() !== '' && !line.startsWith('    ')) {
      break
    }
    codeLines.push(line.startsWith('    ') ? line.slice(4) : '')
    if (line.trim() !== '') {
      nextLine = i + 1
    }
  }
  while (codeLines.at(-1) === '') {
    codeLines.pop()
  }
  return { lang: '', codeLines, nextLine }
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
  if (fence.indent >= 4) {
    // Four-space indentation is CommonMark indented code unless it sits in a list item's content column.
    const contentIndents = enclosingListContentIndents(lines, start)
    const contentIndent = contentIndents.findLast((c) => fence.indent >= c)
    if (contentIndent === undefined || fence.indent - contentIndent > 3) {
      return readIndentedFenceBlock(lines, start)
    }
  }
  const fenceIndent = new RegExp(`^ {0,${fence.indent}}`)
  const codeLines: string[] = []
  let i = start + 1
  while (i < lines.length && !isClosingFence(lines[i] ?? '', fence)) {
    codeLines.push((lines[i] ?? '').replace(fenceIndent, ''))
    i += 1
  }
  return {
    lang: fence.lang,
    codeLines,
    nextLine: i + 1
  }
}
