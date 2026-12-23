import {
  detectTerminalComposerDraft,
  type TerminalComposerDraft
} from '../../../shared/terminal/input/terminal-composer-draft'
import type { HeadlessEmulator } from './headless-emulator'
import type { HeadlessTerminalRow } from './headless-terminal-rows'
import type { RuntimeTerminalRowMetadata } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'

// Why: U+2800 (braille blank) paints nothing but is not whitespace, so statusLines use it for spacer
// rows that a terminal would otherwise collapse; String.raw keeps the orcad bundle ASCII.
const PAINTS_NOTHING_RE = new RegExp(String.raw`^[\s\u2800]*$`)

type TerminalProjectionEmulator = Pick<
  HeadlessEmulator,
  'getBufferTailRows' | 'getVisibleRows' | 'getVisibleBufferRange' | 'getCursorLineContext'
>

export function projectTerminalRows(
  rows: HeadlessTerminalRow[],
  limit = rows.length
): {
  lines: string[]
  tailRows: RuntimeTerminalRowMetadata[]
} {
  const projected: HeadlessTerminalRow[] = []
  let previous = -2
  rows.forEach((row, index) => {
    const text = row.text && row.text.trimEnd()
    if (!text || PAINTS_NOTHING_RE.test(text)) {
      return
    }
    projected.push({
      text,
      metadata: {
        ...row.metadata,
        trailingSpaces: row.metadata.trailingSpaces + row.text.length - text.length,
        wrapped: index === previous + 1 && row.metadata.wrapped
      }
    })
    previous = index
  })
  const kept = projected.length <= limit ? projected : projected.slice(-limit)
  if (kept.length > 0) {
    kept[0].metadata.wrapped = false
  }
  return {
    lines: kept.map((row) => row.text),
    tailRows: kept.map((row) => row.metadata)
  }
}

export function projectTerminalTailLines(
  emulator: TerminalProjectionEmulator,
  limit: number
): { lines: string[]; tailRows: RuntimeTerminalRowMetadata[]; draft?: string } {
  const draft = detectTerminalComposerDraft(emulator.getCursorLineContext())
  const range = draft ? emulator.getVisibleBufferRange() : null
  const visibleCount =
    range && range.endExclusive === range.totalLength ? range.endExclusive - range.start : 0
  // At the bottom the viewport is already the tail's suffix. Include it all before filtering blanks.
  const tail = emulator.getBufferTailRows(limit >= visibleCount ? limit : visibleCount)
  if (draft && visibleCount > 0) {
    blankComposerRows(tail, draft, tail.length - visibleCount)
  }
  return {
    ...projectTerminalRows(tail, limit),
    ...(draft ? { draft: draft.text } : {})
  }
}

export function projectTerminalVisibleLines(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): {
  lines: string[]
  tailRows: RuntimeTerminalRowMetadata[]
  draft?: string
} {
  const visible = emulator.getVisibleRows(options)
  const draft = detectTerminalComposerDraft(emulator.getCursorLineContext(undefined, options))
  if (draft) {
    blankComposerRows(visible, draft)
  }
  return {
    ...projectTerminalRows(visible),
    ...(draft ? { draft: draft.text } : {})
  }
}

function blankComposerRows(
  rows: HeadlessTerminalRow[],
  draft: TerminalComposerDraft,
  start = 0
): void {
  rows[start + draft.promptRow] = {
    text: draft.promptGlyph,
    metadata: { wrapped: false, trailingSpaces: 0 }
  }
  for (let row = draft.promptRow + 1; row <= draft.endRow; row += 1) {
    rows[start + row] = { text: '', metadata: { wrapped: false, trailingSpaces: 0 } }
  }
}

const PROJECTED_PROMPT_GLYPHS: ReadonlySet<string> = new Set(['❯', '›', '»'])

/** Restore blanked drafts before rules inspect what the TUI painted. */
export function restoreProjectedComposerDraft(
  lines: readonly string[],
  draft: string | undefined
): string[] {
  const promptRow = draft ? lines.findLastIndex((line) => PROJECTED_PROMPT_GLYPHS.has(line)) : -1
  if (draft === undefined || promptRow === -1) {
    return [...lines]
  }
  const [first = '', ...rest] = draft.split('\n')
  return [
    ...lines.slice(0, promptRow),
    `${lines[promptRow]} ${first}`,
    ...rest,
    ...lines.slice(promptRow + 1)
  ]
}
