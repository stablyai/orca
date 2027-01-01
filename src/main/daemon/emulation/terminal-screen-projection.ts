import {
  detectTerminalComposerDraft,
  readTerminalComposerTypedText,
  type TerminalComposerDraft,
  type TerminalPaneColumns
} from '#shared/terminal/input/terminal-composer-draft'
import {
  detectHiddenCursorMiniMaxCodeDraft,
  readMiniMaxCodeComposerDraft
} from '#shared/terminal/input/minimax-code-composer'
import type { HeadlessEmulator } from './headless-emulator'
import type { HeadlessTerminalRow } from './headless-terminal-rows'
import type {
  RuntimeTerminalProjection,
  RuntimeTerminalRowMetadata
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalGridReadOptions } from '#shared/terminal/viewport/terminal-line-applied-columns'

// Why: U+2800 (braille blank) paints nothing but is not whitespace, so statusLines use it for spacer
// rows that a terminal would otherwise collapse; String.raw keeps the orcad bundle ASCII.
const PAINTS_NOTHING_RE = new RegExp(String.raw`^[\s\u2800]*$`)

type TerminalProjectionEmulator = Pick<
  HeadlessEmulator,
  | 'getBufferTailRows'
  | 'getVisibleRows'
  | 'getVisibleRowBesidePane'
  | 'getVisibleBufferRange'
  | 'getCursorLineContext'
>

function projectComposer(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): {
  region: TerminalComposerDraft | null
  scrolledPart: string | undefined
  typed: string | undefined
  pane: TerminalPaneColumns | undefined
} {
  const context = emulator.getCursorLineContext(undefined, options)
  const composer =
    detectTerminalComposerDraft(context) ?? detectHiddenCursorMiniMaxCodeDraft(context)
  // Why not part of a draft: a client sizes its clear by `draft` and would leave the hidden rows behind,
  // and a check before Enter would take that part for the whole.
  const scrolledPart = composer?.scrolledText
  const region = scrolledPart === undefined ? composer : null
  // Null means the typed text could not be verified, so report it as painted; '' means none was typed.
  const miniMaxDraft = readMiniMaxCodeComposerDraft(context)
  const observedDraft = miniMaxDraft ?? readTerminalComposerTypedText(context)
  const typed =
    miniMaxDraft === null && observedDraft === ''
      ? ''
      : region && miniMaxDraft !== ''
        ? (observedDraft ?? region.text)
        : undefined
  return { region, scrolledPart, typed, pane: context?.paneColumns }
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
): {
  lines: string[]
  tailRows: RuntimeTerminalRowMetadata[]
  draft?: string
  composerScrolledPart?: string
} {
  const { region, scrolledPart, typed, pane } = projectComposer(emulator)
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
    ...(typed !== undefined ? { draft: typed } : {}),
    ...(scrolledPart === undefined ? {} : { composerScrolledPart: scrolledPart })
  }
}

export function projectTerminalVisibleLines(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): {
  lines: string[]
  tailRows: RuntimeTerminalRowMetadata[]
  draft?: string
  composerDraft?: string
  composerScrolledPart?: string
} {
  const visible = emulator.getVisibleRows(options)
  const { region, scrolledPart, typed, pane } = projectComposer(emulator, options)
  if (region) {
    blankComposerRows(emulator, visible, region, pane)
  }
  return {
    ...projectTerminalRows(visible),
    ...(typed !== undefined ? { draft: typed } : {}),
    ...(region ? { composerDraft: region.text } : {}),
    ...(scrolledPart === undefined ? {} : { composerScrolledPart: scrolledPart })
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
