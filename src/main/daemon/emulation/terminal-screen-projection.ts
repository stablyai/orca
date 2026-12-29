import {
  detectTerminalComposerDraft,
  readTerminalComposerTypedText,
  type TerminalComposerDraft,
  type TerminalPaneColumns
} from '../../../shared/terminal/input/terminal-composer-draft'
import {
  detectHiddenCursorMiniMaxCodeDraft,
  readMiniMaxCodeComposerDraft
} from '../../../shared/terminal/input/minimax-code-composer'
import type { HeadlessEmulator } from './headless-emulator'
import type { HeadlessTerminalRow } from './headless-terminal-rows'
import type {
  ComposerObservation,
  RuntimeTerminalProjection,
  RuntimeTerminalRowMetadata
} from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'

// Why: U+2800 (braille blank) paints nothing but is not whitespace, so statusLines use it for spacer
// rows that a terminal would otherwise collapse; String.raw keeps the orcad bundle ASCII.
const PAINTS_NOTHING_RE = new RegExp(String.raw`^[\s\u2800]*$`)

type TerminalProjectionEmulator = Pick<
  HeadlessEmulator,
  | 'getBufferTailRows'
  | 'getVisibleRows'
  | 'getVisibleRowBesidePane'
  | 'getVisibleBufferRange'
  | 'getAppliedSize'
  | 'getCursorLineContext'
>

function projectComposer(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions,
  observe = false
): {
  observation?: ComposerObservation
  region: TerminalComposerDraft | null
  typed: string | undefined
  pane: TerminalPaneColumns | undefined
} {
  const context = emulator.getCursorLineContext(undefined, options)
  const region = detectTerminalComposerDraft(context) ?? detectHiddenCursorMiniMaxCodeDraft(context)
  // Null means the typed text could not be verified, so report it as painted; '' means none was typed.
  // A projection has no agent, so MiniMax Code's editor is known by its rules around the `›` row.
  const verified =
    region || observe
      ? (readMiniMaxCodeComposerDraft(context) ?? readTerminalComposerTypedText(context))
      : null
  const typed = region && (verified ?? region.text)
  const result = { region, typed: typed || undefined, pane: context?.paneColumns }
  if (!observe) {
    return result
  }
  if (!context || verified === null) {
    return { ...result, observation: region ? 'ambiguous' : 'unrecognized' }
  }
  if (verified) {
    return { ...result, observation: typed ? 'text' : 'ambiguous' }
  }
  // The draft reader trims padding. A cursor beyond the prompt may hide a whitespace draft.
  const width = context.paneColumns
    ? context.paneColumns.end - context.paneColumns.start
    : emulator.getAppliedSize().cols
  const rule = (row: string) => row.length === width && /^[\u2500\u2501-]{8,}$/.test(row)
  const complete =
    !context.cursorHidden &&
    /^[\u276F\u203A] $/.test(context.beforeCursor) &&
    !context.rawAfterCursor.trim() &&
    rule(context.rows.at(-2) ?? '') &&
    rule(context.rowsBelow[0] ?? '') &&
    !context.rowsWrapped?.at(-1)
  return { ...result, observation: complete ? 'empty' : 'ambiguous' }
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
  const { region, typed, pane } = projectComposer(emulator)
  const range = region ? emulator.getVisibleBufferRange() : null
  const visibleCount =
    range && range.endExclusive === range.totalLength ? range.endExclusive - range.start : 0
  // At the bottom the viewport is already the tail's suffix. Include it all before filtering blanks.
  const tail = emulator.getBufferTailRows(limit >= visibleCount ? limit : visibleCount)
  if (region && visibleCount > 0) {
    blankComposerRows(emulator, tail, region, pane, tail.length - visibleCount)
  }
  return {
    ...projectTerminalRows(tail, limit),
    ...(typed ? { draft: typed } : {})
  }
}

export function projectTerminalVisibleLines(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions,
  observe = false
): {
  observation?: ComposerObservation
  lines: string[]
  tailRows: RuntimeTerminalRowMetadata[]
  draft?: string
  composerDraft?: string
} {
  const visible = emulator.getVisibleRows(options)
  const { region, typed, pane, observation } = projectComposer(emulator, options, observe)
  if (region) {
    blankComposerRows(emulator, visible, region, pane)
  }
  return {
    ...projectTerminalRows(visible),
    ...(observation ? { observation } : {}),
    ...(typed ? { draft: typed } : {}),
    ...(region ? { composerDraft: region.text } : {})
  }
}

function blankComposerRows(
  emulator: TerminalProjectionEmulator,
  rows: HeadlessTerminalRow[],
  draft: TerminalComposerDraft,
  pane: TerminalPaneColumns | undefined,
  start = 0
): void {
  for (let row = draft.promptRow; row <= draft.endRow; row += 1) {
    const text = row === draft.promptRow ? draft.promptGlyph : ''
    rows[start + row] = {
      text: pane ? emulator.getVisibleRowBesidePane(row, pane, text) : text,
      metadata: { wrapped: false, trailingSpaces: 0 }
    }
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
