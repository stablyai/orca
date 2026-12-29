import {
  claudeComposerSuggestion,
  detectTerminalComposerDraft,
  readTerminalComposerTypedText,
  type TerminalComposerDraft
} from '../../../shared/terminal/input/terminal-composer-draft'
import {
  detectHiddenCursorMiniMaxCodeDraft,
  readMiniMaxCodeComposerDraft
} from '../../../shared/terminal/input/minimax-code-composer'
import type { HeadlessEmulator } from './headless-emulator'
import type { HeadlessTerminalRow } from './headless-terminal-rows'
import type {
  RuntimeTerminalProjection,
  RuntimeTerminalRowMetadata
} from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'

// Why: U+2800 (braille blank) paints nothing but is not whitespace, so statusLines use it for spacer
// rows that a terminal would otherwise collapse; String.raw keeps the orcad bundle ASCII.
const PAINTS_NOTHING_RE = new RegExp(String.raw`^[\s\u2800]*$`)

type TerminalProjectionEmulator = Pick<
  HeadlessEmulator,
  'getBufferTailRows' | 'getVisibleRows' | 'getVisibleBufferRange' | 'getCursorLineContext'
>

function projectComposer(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): {
  region: TerminalComposerDraft | null
  typed?: string
  claudeSuggestion?: RuntimeTerminalProjection['claudeSuggestion']
} {
  const context = emulator.getCursorLineContext(undefined, options)
  const region = detectTerminalComposerDraft(context) ?? detectHiddenCursorMiniMaxCodeDraft(context)
  if (context && region?.promptGlyph === '❯') {
    const claudeSuggestion = claudeComposerSuggestion(context)
    if (claudeSuggestion) {
      return { region, claudeSuggestion }
    }
  }
  // Null means the typed text could not be verified, so report it as painted; '' means none was typed.
  // A projection has no agent, so MiniMax Code's editor is known by its rules around the `›` row.
  const typed =
    region &&
    (readMiniMaxCodeComposerDraft(context) ?? readTerminalComposerTypedText(context) ?? region.text)
  return { region, typed: typed || undefined }
}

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
  const { region, typed } = projectComposer(emulator)
  const range = region ? emulator.getVisibleBufferRange() : null
  const visibleCount =
    range && range.endExclusive === range.totalLength ? range.endExclusive - range.start : 0
  // At the bottom the viewport is already the tail's suffix. Include it all before filtering blanks.
  const tail = emulator.getBufferTailRows(limit >= visibleCount ? limit : visibleCount)
  if (region && visibleCount > 0) {
    blankComposerRows(tail, region, tail.length - visibleCount)
  }
  return {
    ...projectTerminalRows(tail, limit),
    ...(typed ? { draft: typed } : {})
  }
}

export function projectTerminalVisibleLines(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): RuntimeTerminalProjection & { tailRows: RuntimeTerminalRowMetadata[] } {
  const visible = emulator.getVisibleRows(options)
  const { region, typed, claudeSuggestion } = projectComposer(emulator, options)
  if (region) {
    blankComposerRows(visible, region)
  }
  return {
    ...projectTerminalRows(visible),
    ...(typed ? { draft: typed } : {}),
    ...(region ? { composerDraft: region.text } : {}),
    ...(claudeSuggestion ? { claudeSuggestion } : {})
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

/** The composer text a projection blanked. Older daemons send it as `draft`. */
export function projectedComposerDraft(
  screen: Pick<RuntimeTerminalProjection, 'draft' | 'composerDraft'>
): string | undefined {
  return screen.composerDraft ?? screen.draft
}

const PROJECTED_PROMPT_GLYPHS: ReadonlySet<string> = new Set(['❯', '›', '»'])

/** The row a projection blanked the composer draft on; -1 when none shows. */
export function projectedPromptRow(lines: readonly string[]): number {
  return lines.findLastIndex((line) => PROJECTED_PROMPT_GLYPHS.has(line))
}

/** Restore blanked drafts before rules inspect what the TUI painted. */
export function restoreProjectedComposerDraft(
  lines: readonly string[],
  draft: string | undefined
): string[] {
  const promptRow = draft ? projectedPromptRow(lines) : -1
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
