import { readMathContextCandidate, type MathBuffer, type MathCell } from './terminal-math-source'

const CONTEXT_LOOKBACK = 256

const SHELL_PROMPT =
  /^ *(?:[^\s@:$]+@[\w.-]+(?::[^$#]*[$#] | (?:[^$%#]+ )?[%#] | [~/.][^>]*> )|(?:PS )?[A-Za-z]:\\[^>]*> |\$ [A-Za-z_./~])/
const GLYPH_PROMPT = /^ *[➜❯] +(?=[\p{L}\p{N}_./~-])/u
const SHELL_COMMAND_CUE = /^(?:echo|printf|[./~]\S+)(?: |$)|(?:^| )(?:['"]|--?[A-Za-z]|git:\()/

export function isShellPrompt(line: string): boolean {
  if (SHELL_PROMPT.test(line)) {
    return true
  }
  const glyph = GLYPH_PROMPT.exec(line)
  // Prompt glyphs also appear in TUIs; require a command or shell syntax after them.
  return glyph !== null && SHELL_COMMAND_CUE.test(line.slice(glyph[0].length))
}

const CODE_FENCE_MARKER = /^ *(`{3,}|~{3,})(.*)$/
const INDENTED_LIST_MARKER = /^ {4,}(?:\d+[.)]|[-*+•◦▪▸]) /
const DIFF_HUNK_MARKER = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/
const DIFF_FILE_MARKER = /^(?:diff --git |--- a\/|\+\+\+ b\/)/

type DiffHunk = { oldRows: number; newRows: number }
export type ScanContext = {
  fence: string
  diff?: DiffHunk
  previousBlank?: boolean
  indented?: boolean
}

function consumeDiffLine(line: string, hunk: DiffHunk): boolean {
  if (line.startsWith('\\ No newline at end of file')) {
    return true
  }
  const prefix = line[0]
  const old = prefix === ' ' || prefix === '-'
  const added = prefix === ' ' || prefix === '+'
  if ((!old && !added) || (old && hunk.oldRows === 0) || (added && hunk.newRows === 0)) {
    return false
  }
  hunk.oldRows -= Number(old)
  hunk.newRows -= Number(added)
  return true
}

function advanceFence(line: string, fence: string): string {
  const marker = CODE_FENCE_MARKER.exec(line)
  if (!marker) {
    return fence
  }
  const [, run, info] = marker
  if (fence) {
    return run[0] === fence[0] && run.length >= fence.length && !info.trim() ? '' : fence
  }
  return run[0] === '~' || !info.includes('`') ? run : ''
}

export function consumeCodeContext(
  line: string,
  context: ScanContext,
  insideDisplay?: boolean
): boolean {
  if (context.fence) {
    context.fence = advanceFence(line, context.fence)
    return true
  }
  const hunk = DIFF_HUNK_MARKER.exec(line)
  if (hunk) {
    context.diff = { oldRows: Number(hunk[1] ?? 1), newRows: Number(hunk[2] ?? 1) }
    return true
  }
  if (context.diff && consumeDiffLine(line, context.diff)) {
    return true
  }
  context.diff = undefined
  context.fence = advanceFence(line, '')
  if (context.fence || DIFF_FILE_MARKER.test(line)) {
    return true
  }
  if (insideDisplay === undefined) {
    return false
  }
  const blank = !line.trim()
  if (!blank) {
    // Markdown indented code can survive a TUI stripping the fence markers.
    context.indented =
      !insideDisplay &&
      Boolean(context.indented || context.previousBlank !== false) &&
      line.startsWith('    ') &&
      !INDENTED_LIST_MARKER.test(line)
  }
  context.previousBlank = blank
  return context.indented ?? false
}

export function seedScanContext<Cell extends MathCell>(
  buffer: MathBuffer<Cell>,
  start: number,
  cols: number
): ScanContext {
  const context: ScanContext = { fence: '' }
  const cell = buffer.getNullCell?.()
  for (let row = Math.max(0, start - CONTEXT_LOOKBACK); row < start; row++) {
    const candidate = readMathContextCandidate(
      buffer.getLine(row),
      cols,
      cell,
      context.diff !== undefined
    )
    if (candidate !== undefined) {
      consumeCodeContext(candidate, context)
    }
  }
  return context
}
