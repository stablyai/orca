import {
  detectTerminalComposerDraft,
  readTerminalComposerTypedDraft
} from '../../../shared/terminal/input/terminal-composer-draft'
import type { HeadlessEmulator } from './headless-emulator'
import type { HeadlessTerminalRow } from './headless-terminal-rows'
import type { RuntimeTerminalRowMetadata } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'

type TerminalProjectionEmulator = Pick<
  HeadlessEmulator,
  'getBufferTailRows' | 'getVisibleRows' | 'getVisibleBufferRange' | 'getCursorLineContext'
>

function projectedComposer(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): {
  region: ReturnType<typeof detectTerminalComposerDraft>
  typed: string | undefined
  composerDraft: string | undefined
} {
  const context = emulator.getCursorLineContext(undefined, options)
  const region = detectTerminalComposerDraft(context)
  const typed = readTerminalComposerTypedDraft(context)
  return {
    region: region ?? typed,
    typed: typed?.text || undefined,
    composerDraft: region?.text
  }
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
    if (!row.text.trim()) {
      return
    }
    projected.push({
      text: row.text.trimEnd(),
      metadata: {
        ...row.metadata,
        trailingSpaces: row.metadata.trailingSpaces + row.text.length - row.text.trimEnd().length,
        wrapped: index === previous + 1 && row.metadata.wrapped
      }
    })
    previous = index
  })
  const kept = projected.slice(-limit)
  return {
    lines: kept.map((row) => row.text),
    tailRows: kept.map((row, index) => ({
      ...row.metadata,
      wrapped: index > 0 && row.metadata.wrapped
    }))
  }
}

export function projectTerminalTailLines(
  emulator: TerminalProjectionEmulator,
  limit: number
): { lines: string[]; tailRows: RuntimeTerminalRowMetadata[]; draft?: string } {
  const tail = emulator.getBufferTailRows(limit)
  const visible = emulator.getVisibleRows()
  const visibleRange = emulator.getVisibleBufferRange()
  const { region, typed } = projectedComposer(emulator)
  if (region && visibleRange.endExclusive === visibleRange.totalLength) {
    visible[region.promptRow] = {
      text: region.promptGlyph,
      metadata: { wrapped: false, trailingSpaces: 0 }
    }
    for (let row = region.promptRow + 1; row <= region.endRow; row += 1) {
      visible[row] = { text: '', metadata: { wrapped: false, trailingSpaces: 0 } }
    }
    const scrollbackTail = tail.slice(0, Math.max(0, tail.length - visible.length))
    tail.splice(0, tail.length, ...scrollbackTail, ...visible)
  }
  return {
    ...projectTerminalRows(tail, limit),
    ...(typed ? { draft: typed } : {})
  }
}

export function projectTerminalVisibleLines(
  emulator: TerminalProjectionEmulator,
  options?: TerminalGridReadOptions
): {
  lines: string[]
  tailRows: RuntimeTerminalRowMetadata[]
  draft?: string
  composerDraft: string | undefined
} {
  const visible = emulator.getVisibleRows(options)
  const { region, typed, composerDraft } = projectedComposer(emulator, options)
  if (region) {
    visible[region.promptRow] = {
      text: region.promptGlyph,
      metadata: { wrapped: false, trailingSpaces: 0 }
    }
    for (let row = region.promptRow + 1; row <= region.endRow; row += 1) {
      visible[row] = { text: '', metadata: { wrapped: false, trailingSpaces: 0 } }
    }
  }
  return {
    ...projectTerminalRows(visible),
    ...(typed ? { draft: typed } : {}),
    composerDraft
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
